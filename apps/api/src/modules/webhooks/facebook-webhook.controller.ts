import { Controller, Get, Post, Req, Res, Query } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import { Request, Response } from 'express';
import { WebhookService } from './webhook.service';
import { getFacebookRecipientChannel } from '../../common/utils/channel-tokens';

/**
 * Pages that share this Meta app but whose chats belong to another system.
 * A Meta app has a single Page webhook URL, so events for these pages arrive
 * here and are relayed as-is. The raw body and Meta's signature header are
 * passed through untouched, so the receiver can verify the signature itself.
 */
const FORWARDED_PAGES: Record<string, string> = {
  // Chon decor รับตกแต่งภายใน → chon-decor-app chat inbox
  '1908365006076160': 'https://chon-decor-api-production.up.railway.app/v3/chat/webhooks/facebook/cmxo6qluk0000z11sfv3t8eh1',
};

function forwardPageEvents(req: RawBodyRequest<Request>, data: any) {
  if (!req.rawBody) return;
  const urls = new Set<string>();
  for (const entry of data.entry || []) {
    const url = FORWARDED_PAGES[String(entry.id)];
    if (url) urls.add(url);
  }
  for (const url of urls) {
    fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-hub-signature-256': String(req.headers['x-hub-signature-256'] || ''),
      },
      body: new Uint8Array(req.rawBody),
    })
      .then((r) => {
        if (!r.ok) console.warn(`Facebook forward to ${url} returned ${r.status}`);
      })
      .catch((e) => console.warn(`Facebook forward to ${url} failed: ${e.message}`));
  }
}

@Controller('webhooks/facebook')
export class FacebookWebhookController {
  constructor(private readonly webhookService: WebhookService) {}

  @Get()
  verify(
    @Query('hub.mode') mode: string,
    @Query('hub.verify_token') verifyToken: string,
    @Query('hub.challenge') challenge: string,
    @Res() res: Response,
  ) {
    const expectedToken = process.env.FB_VERIFY_TOKEN || 'itpoom';
    if (mode === 'subscribe' && verifyToken === expectedToken) {
      console.log('Facebook webhook verified');
      return res.status(200).send(challenge);
    }
    return res.sendStatus(403);
  }

  @Post()
  async handleFacebookWebhook(@Req() req: RawBodyRequest<Request>, @Res() res: Response) {
    const data = req.body;

    if (data.object !== 'page') {
      return res.sendStatus(200);
    }

    // Relay other systems' pages first; never let it delay or break our own handling.
    forwardPageEvents(req, data);

    for (const entry of data.entry) {
      for (const event of entry.messaging || []) {
        if (!event.message) continue;

        const recipientID = event.recipient.id;
        const channelInfo = getFacebookRecipientChannel(recipientID);
        if (!channelInfo) continue;

        const fbToken = channelInfo.token;
        const fbbot = channelInfo.channel;

        if (event.message.text) {
          await this.webhookService.processFacebookTextMessage(
            event.sender.id,
            event.message,
            event.timestamp,
            fbToken,
            fbbot,
          );
        } else if (event.message.attachments) {
          const attachments = event.message.attachments;
          for (let i = 0; i < attachments.length; i++) {
            const attachment = attachments[i];
            const type = attachment.type; // image, video, audio, file
            const url = attachment.payload?.url;
            if (!url) continue;

            // Append index for multiple attachments to avoid duplicate message IDs
            const msgId = attachments.length > 1
              ? `${event.message.mid}_${i}`
              : event.message.mid;

            if (type === 'image') {
              await this.webhookService.processFacebookImageMessage(
                url,
                event.sender.id,
                msgId,
                fbToken,
                fbbot,
              );
            } else {
              // video, audio, file, sticker
              await this.webhookService.processFacebookMediaMessage(
                event.sender.id,
                msgId,
                event.timestamp,
                url,
                type,
                fbToken,
                fbbot,
              );
            }
          }
        } else if (event.message.sticker_id) {
          // Sticker-only message (no text, no attachments)
          await this.webhookService.processFacebookStickerMessage(
            event.sender.id,
            event.message,
            event.timestamp,
            fbToken,
            fbbot,
          );
        }
      }
    }

    return res.sendStatus(200);
  }
}
