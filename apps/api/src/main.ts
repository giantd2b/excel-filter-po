import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { join } from 'path';
import { AppModule } from './app.module';
import { WELL_KNOWN_PATHS } from './modules/mcp/oauth.controller';

async function bootstrap() {
  // rawBody: verify HMAC signatures on inbound webhooks (iris-job)
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });

  // metadata ของ MCP OAuth ต้องอยู่ที่ราก origin (/.well-known/...) ไม่ใช่ใต้ /api
  app.setGlobalPrefix('api', { exclude: WELL_KNOWN_PATHS });

  app.enableCors({
    origin: true,
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    credentials: true,
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
    }),
  );

  // Serve frontend static files
  const publicPath = join(__dirname, 'public');
  const express = require('express');
  const fs = require('fs');

  // Serve static guide pages (not part of SPA)
  const staticPath = join(__dirname, '..', 'static');
  if (fs.existsSync(staticPath)) {
    app.use('/guide', express.static(join(staticPath, 'guide')));
    // App deep-link bounce pages (e.g. /open/bookings/ → iriscrm://bookings, else web)
    app.use('/open', express.static(join(staticPath, 'open')));
  }

  if (fs.existsSync(publicPath)) {
    console.log(`Serving frontend from: ${publicPath}`);
    app.use(express.static(publicPath));
    // IRIS Catering storefronts (/catering = both lines, /buffet, /chinese): the same booking bundle
    // (assets stay under /booking/), the app switches lines/brand/theme by looking at its own path
    const bookingIndex = join(publicPath, 'booking', 'index.html');
    if (fs.existsSync(bookingIndex)) {
      for (const p of ['/catering', '/buffet', '/chinese']) app.use(p, (_req: any, res: any) => res.sendFile(bookingIndex));
    }

    // SPA fallback — serve index.html for all non-API routes
    app.use((req: any, res: any, next: any) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/inbox') || req.path.startsWith('/socket.io') || req.path.startsWith('/guide') || req.path.startsWith('/open') || req.path.startsWith('/.well-known/')) {
        return next();
      }
      res.sendFile(join(publicPath, 'index.html'));
    });
  } else {
    console.log(`No frontend found at: ${publicPath}`);
  }

  const port = process.env.PORT || 3000;
  await app.listen(port);
  console.log(`API server running on http://localhost:${port}`);
}
bootstrap();
