import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { allows, buildMcpServer, cursorBkk, dateTimeBkk, maskPhone, momentMs, scrub, summarizeQuotations, ymdBkk, type McpCaller, type McpData } from './mcp-tools';

const ADMIN: McpCaller = { adminId: 'uid-admin', name: 'แอดมิน เอ', role: 'ADMIN', scopes: ['crm:read'] };

// แถวจำลองใส่ฟิลด์ภายใน/อ่อนไหวไว้ด้วย เพื่อพิสูจน์ว่าไม่หลุดออกไป
const customer = {
  id: 'U123__Line_IRIS',
  platformUserId: 'U1234567890abcdef',
  displayName: 'Somchai',
  nickname: 'คุณสมชาย งานบวช',
  pictureUrl: 'https://profile.line-scdn.net/secret-pic',
  profilePic: 'https://profile.line-scdn.net/secret-pic-2',
  markAsReadToken: 'READ-TOKEN-SECRET',
  channel: 'Line_IRIS',
  channelType: 'LINE',
  phoneNumber: '081-234-5678',
  phoneClean: '0812345678',
  additionalPhones: ['0898765432'],
  status: 'OPEN',
  unreadCount: 2,
  lastMessageAt: new Date('2026-12-13T18:30:00Z'), // 14 ธ.ค. 01:30 เวลาไทย
  lastMessagePreview: 'โอนแล้วค่ะ บัญชี 123-4-56789-0',
  assignedToId: 'uid-sales',
  assignedToName: 'เซลล์ บี',
  firstContactAt: new Date('2026-11-30T17:00:00Z'),
  nextJobDate: new Date('2026-12-20T00:00:00Z'),
  nextJobTitle: 'งานบวช 20 ธ.ค.',
  nextJobNo: 'J2612-014',
  tags: [{ tag: { id: 'tag-1', name: 'VIP', color: '#fff' } }],
  notes: [{ id: 'n1', text: 'บัตร ปชช 1-1234-56789-01-2 ขอใบกำกับ', authorId: 'uid-sales', authorName: 'เซลล์ บี', createdAt: new Date('2026-12-01T03:00:00Z') }],
  _count: { messages: 42 },
};
const msg = (i: number, over: Record<string, unknown> = {}) => ({
  id: `m${i}`,
  text: `ข้อความ ${i}`,
  sender: i % 2 ? 'USER' : 'ADMIN',
  adminId: 'uid-sales',
  adminName: 'เซลล์ บี',
  timestamp: Date.parse('2026-12-10T03:00:00Z') + i * 1000,
  mediaType: null,
  mediaUrl: null,
  quoteToken: 'QUOTE-TOKEN',
  replyTo: null,
  ...over,
});
const quote = (over: Record<string, unknown> = {}) => ({
  docNo: 'QT2612-0001',
  date: '2026-12-05T00:00:00.000Z',
  customer: 'บริษัท เอ จำกัด',
  project: 'งานเลี้ยง 20 ธ.ค. 69',
  grandTotal: 50000,
  salesName: 'บี',
  status: 'DEPOSITED',
  editUrl: 'https://fa.example.com/quotations/QT2612-0001',
  crmCustomerId: 'U123__Line_IRIS',
  crmDisplayName: 'คุณสมชาย งานบวช',
  crmChannel: 'Line_IRIS',
  crmChannelLabel: 'LINE IRIS',
  phone: '0812345678',
  contactPhone: '081-234-5678',
  internalNotes: 'ลูกค้าโอนเข้า 987-6-54321-0',
  shareToken: 'SHARE-TOKEN-SECRET',
  publicUrl: 'https://fa.example.com/q/SHARE-TOKEN-SECRET',
  depositAmount: 15000,
  origin: 'chat',
  jobDate: '2026-12-20',
  daysUntilJob: 6,
  daysSinceQuote: 9,
  ...over,
});
const slip = (over: Record<string, unknown> = {}) => ({
  id: 's1',
  imageUrl: 'https://storage.example.com/slip-secret.jpg',
  customerId: 'U123__Line_IRIS',
  bankName: 'กสิกรไทย',
  amount: '15000.00',
  senderName: 'นาย สมชาย ใจดี',
  receiverName: 'บจก. ไอริส',
  referenceNumber: 'REF0123456789',
  matchedDocNo: 'QT2612-0001',
  detectedAt: new Date('2026-12-06T04:00:00Z'),
  ...over,
});
const booking = {
  id: 'bk-uuid',
  code: 'TB-261201-001',
  status: 'NEW',
  occasion: 'ทำบุญบ้าน',
  eventDate: '2026-12-25',
  timeSlot: 'เช้า',
  venue: 'บ้านเลขที่ 9',
  amphoe: 'บางละมุง',
  province: 'ชลบุรี',
  packageName: 'PRIME',
  foodMode: 'buffet',
  guests: 50,
  tables: 0,
  monks: 9,
  estimatedTotal: 35000,
  depositAmount: 5000,
  travelFee: 500,
  wantVat: true,
  customerName: 'สมหญิง',
  phone: '0891112222',
  taxId: '0105551234567',
  customerAddress: '99/9 ถนนลับ',
  billingLine: '99/9 ถนนลับ',
  note: 'โทรกลับ 0891112222',
  source: 'web',
  channel: null,
  salesName: null,
  customerId: null,
  quotationDocNo: 'QT2612-0002',
  quotationPublicUrl: 'https://fa.example.com/q/BOOKING-SHARE',
  quotationSentAt: null,
  createdAt: new Date('2026-12-01T05:00:00Z'),
};

function fakeData(over: Partial<McpData> = {}): McpData & { calls: Record<string, unknown[][]> } {
  const calls: Record<string, unknown[][]> = {};
  const rec = <T>(name: string, value: T) => async (...args: unknown[]) => {
    (calls[name] ??= []).push(args);
    return value;
  };
  return {
    calls,
    searchCustomers: rec('searchCustomers', [customer]),
    customer: async (id: string) => (id === customer.id ? customer : null),
    messages: rec('messages', [msg(3), msg(2), msg(1)]),
    quotations: async () => ({ rows: [quote(), quote({ docNo: 'QT2612-0003', status: 'PENDING', grandTotal: 20000, date: '2026-12-08', crmCustomerId: 'other', origin: 'manual', crmSalesName: 'ซี' })], updatedAt: Date.parse('2026-12-14T02:00:00Z') }),
    quotationDetail: async (docNo: string) =>
      docNo === 'QT2612-0001'
        ? { docNo, status: 'DEPOSITED', date: '2026-12-05T00:00:00.000Z', customer: 'บริษัท เอ จำกัด', subtotal: '46,728.97', vatAmount: '3,271.03', grandTotal: '50,000.00', netTotal: '50,000.00', depositAmount: 15000, shareToken: 'SHARE-TOKEN-SECRET', publicUrl: 'https://fa.example.com/q/SHARE-TOKEN-SECRET', contactAddress: '99/9 ถนนลับ', paymentInfo: 'กสิกร 123-4-56789-0', items: [{ description: 'บุฟเฟ่ต์', detail: '50 ท่าน', quantity: 50, unit: 'ท่าน', unitPrice: '934.58', amount: '46,728.97', productId: 'prod-1' }] }
        : null,
    slips: rec('slips', [slip(), slip({ id: 's2', amount: null, matchedDocNo: null, bankName: null, detectedAt: new Date('2026-12-06T18:00:00Z') })]),
    slipsOfCustomer: rec('slipsOfCustomer', [slip()]),
    customerNames: rec('customerNames', [{ id: customer.id, displayName: 'Somchai', nickname: customer.nickname }]),
    bookings: rec('bookings', [booking]),
    ...over,
  } as any;
}

async function connect(data: McpData, caller: McpCaller | null) {
  const server = buildMcpServer(data, caller);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '1' });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r: any = await client.callTool({ name, arguments: args });
    const text = r.content?.[0]?.text ?? '';
    return { isError: !!r.isError, text, json: r.isError ? null : JSON.parse(text) };
  };
  return { client, call };
}

const SECRETS = ['SECRET', 'secret', 'U1234567890abcdef', 'line-scdn', '123-4-56789-0', '987-6-54321-0', '1-1234-56789-01-2', '0105551234567', 'ถนนลับ', 'ใจดี', 'REF0123456789', 'uid-sales', 'QUOTE-TOKEN', 'fa.example.com', 'prod-1', 'bk-uuid'];
const expectClean = (text: string) => {
  for (const s of SECRETS) expect(text).not.toContain(s);
};

describe('access', () => {
  it('needs the crm:read scope and an admin role', () => {
    expect(allows(ADMIN, ['ADMIN', 'SUPER_ADMIN'])).toBe(true);
    expect(allows({ ...ADMIN, role: 'AGENT' }, ['ADMIN', 'SUPER_ADMIN'])).toBe(false);
    expect(allows({ ...ADMIN, scopes: [] }, ['ADMIN', 'SUPER_ADMIN'])).toBe(false);
    expect(allows(null, ['ADMIN'])).toBe(false);
  });

  it('exposes no tools to an agent or an anonymous caller', async () => {
    for (const caller of [null, { ...ADMIN, role: 'AGENT' }]) {
      const { client } = await connect(fakeData(), caller);
      await expect(client.listTools()).rejects.toThrow(); // ไม่มี tool = ไม่ประกาศ capability นี้เลย
    }
  });

  it('offers only read-only tools', async () => {
    const { client } = await connect(fakeData(), ADMIN);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      ['get_chat_history', 'get_customer', 'get_deposit_report', 'get_quotation', 'get_sales_summary', 'list_bookings', 'list_quotations', 'search_customers', 'whoami'].sort(),
    );
    for (const t of tools) expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });
});

describe('scrub', () => {
  it('hides national id / tax id and bank account numbers but keeps phones, dates and document numbers', () => {
    expect(scrub('บัตร 1-1234-56789-01-2 ค่ะ')).toBe('บัตร [เลข 13 หลัก] ค่ะ');
    expect(scrub('เลขผู้เสียภาษี 0105551234567')).toBe('เลขผู้เสียภาษี [เลข 13 หลัก]');
    expect(scrub('โอนเข้า กสิกร 123-4-56789-0 นะคะ')).toBe('โอนเข้า กสิกร [เลขบัญชี/เลขอ้างอิง] นะคะ');
    expect(scrub('บัญชี1234567890')).toBe('บัญชี[เลขบัญชี/เลขอ้างอิง]');
    expect(scrub('บัญชี 081-2-34567-8')).toBe('บัญชี [เลขบัญชี/เลขอ้างอิง]'); // รูปแบบเลขบัญชี แม้ขึ้นต้น 08
    expect(scrub('บัตร 4111 1111 1111 1111')).toBe('บัตร [เลขบัญชี/เลขอ้างอิง]');
    expect(scrub('โทร 081-234-5678 หรือ 0898765432')).toBe('โทร 081-234-5678 หรือ 0898765432');
    expect(scrub('โทร +66 81 234 5678')).toBe('โทร +66 81 234 5678');
    expect(scrub('ใบเสนอราคา QT2612001234 วันที่ 2026-12-14 10:30 ยอด 25,000 บาท 50 ท่าน')).toBe('ใบเสนอราคา QT2612001234 วันที่ 2026-12-14 10:30 ยอด 25,000 บาท 50 ท่าน');
  });

  it('masks phones in lists', () => {
    expect(maskPhone('081-234-5678')).toBe('xxx-xxx-5678');
    expect(maskPhone(null)).toBeNull();
  });
});

describe('dates', () => {
  it('uses Bangkok time', () => {
    expect(ymdBkk(new Date('2026-12-13T18:30:00Z'))).toBe('2026-12-14');
    expect(ymdBkk('2026-12-05')).toBe('2026-12-05');
    expect(dateTimeBkk(new Date('2026-12-13T18:30:00Z'))).toBe('2026-12-14 01:30');
    expect(momentMs('2026-12-14')).toBe(Date.parse('2026-12-13T17:00:00Z'));
    expect(momentMs('2026-12-14 01:30')).toBe(Date.parse('2026-12-13T18:30:00Z'));
    const ms = Date.parse('2026-12-13T18:30:15.123Z');
    expect(momentMs(cursorBkk(ms))).toBe(ms);
  });
});

describe('customers', () => {
  it('search returns shaped rows with masked phones and nothing internal', async () => {
    const data = fakeData();
    const { call } = await connect(data, ADMIN);
    const r = await call('search_customers', { search: 'สมชาย', limit: 10 });
    expect(data.calls.searchCustomers[0]).toEqual([{ search: 'สมชาย' }, 11]);
    expect(r.json.customers[0]).toMatchObject({
      id: 'U123__Line_IRIS',
      name: 'คุณสมชาย งานบวช',
      chatDisplayName: 'Somchai',
      channel: 'LINE IRIS',
      phone: 'xxx-xxx-5678',
      tags: ['VIP'],
      assignedTo: 'เซลล์ บี',
      lastMessageAt: '2026-12-14 01:30',
      lastMessagePreview: 'โอนแล้วค่ะ บัญชี [เลขบัญชี/เลขอ้างอิง]',
      nextJob: { date: '2026-12-20', jobNo: 'J2612-014' },
    });
    expect(r.text).not.toContain('0812345678');
    expectClean(r.text);
  });

  it('detail has full phones, scrubbed notes, quotations of that customer only, bookings and slips', async () => {
    const { call } = await connect(fakeData(), ADMIN);
    const r = await call('get_customer', { customerId: 'U123__Line_IRIS' });
    expect(r.json.phones).toEqual(['081-234-5678', '0898765432']);
    expect(r.json.totalMessages).toBe(42);
    expect(r.json.notes[0]).toEqual({ at: '2026-12-01 10:00', by: 'เซลล์ บี', text: 'บัตร ปชช [เลข 13 หลัก] ขอใบกำกับ' });
    expect(r.json.quotations.map((q: any) => q.docNo)).toEqual(['QT2612-0001']);
    expect(r.json.recentSlips[0]).toEqual({ detectedAt: '2026-12-06 11:00', amount: 15000, bank: 'กสิกรไทย', matchedQuotation: 'QT2612-0001', customerId: 'U123__Line_IRIS' });
    expectClean(r.text);
  });

  it('still answers when IRIS Quotation is down, and reports unknown customers', async () => {
    const { call } = await connect(fakeData({ quotations: async () => { throw new Error('ECONNREFUSED 10.0.0.1'); } }), ADMIN);
    const ok = await call('get_customer', { customerId: 'U123__Line_IRIS' });
    expect(ok.json).toMatchObject({ quotations: [], quotationsAvailable: false });
    const missing = await call('get_customer', { customerId: 'nope' });
    expect(missing).toMatchObject({ isError: true, text: 'ไม่พบลูกค้านี้' });
  });
});

describe('chat history', () => {
  it('returns oldest→newest with a precise cursor, without media urls or ids', async () => {
    const data = fakeData({
      messages: async () => [msg(4, { text: null, mediaType: 'IMAGE', mediaUrl: 'https://storage.example.com/slip-secret.jpg' }), msg(3, { text: 'เลขบัญชี 123-4-56789-0' }), msg(2, { replyTo: { text: 'ราคาเท่าไหร่คะ', mediaType: null } }), msg(1)],
    });
    const { call } = await connect(data, ADMIN);
    const r = await call('get_chat_history', { customerId: 'U123__Line_IRIS', limit: 3 });
    expect(r.json.count).toBe(3);
    expect(r.json.hasOlder).toBe(true);
    expect(momentMs(r.json.nextBefore)).toBe(msg(2).timestamp);
    expect(r.json.messages).toEqual([
      { at: '2026-12-10 10:00', from: 'admin', adminName: 'เซลล์ บี', text: 'ข้อความ 2', replyTo: 'ราคาเท่าไหร่คะ' },
      { at: '2026-12-10 10:00', from: 'customer', text: 'เลขบัญชี [เลขบัญชี/เลขอ้างอิง]' },
      { at: '2026-12-10 10:00', from: 'admin', adminName: 'เซลล์ บี', text: null, media: 'image' },
    ]);
    expectClean(r.text);
  });

  it('passes the time window to the data layer and rejects unknown customers', async () => {
    const data = fakeData();
    const { call } = await connect(data, ADMIN);
    await call('get_chat_history', { customerId: 'U123__Line_IRIS', before: '2026-12-11', after: '2026-12-10 08:00', search: 'มัดจำ' });
    expect(data.calls.messages[0]).toEqual(['U123__Line_IRIS', { beforeMs: Date.parse('2026-12-10T17:00:00Z'), afterMs: Date.parse('2026-12-10T01:00:00Z') - 1, search: 'มัดจำ' }, 51]);
    const { call: call2 } = await connect(fakeData({ messages: async () => [] }), ADMIN);
    expect(await call2('get_chat_history', { customerId: 'nope' })).toMatchObject({ isError: true, text: 'ไม่พบลูกค้านี้' });
    expect((await call2('get_chat_history', { customerId: 'x', limit: 5000 })).isError).toBe(true);
  });
});

describe('quotations', () => {
  it('lists with filters and totals over every match, without share links or phones', async () => {
    const { call } = await connect(fakeData(), ADMIN);
    const all = await call('list_quotations', {});
    expect(all.json.syncedAt).toBe('2026-12-14 09:00');
    expect(all.json.totals).toMatchObject({ count: 2, total: 70000, depositedCount: 1, depositedTotal: 50000, openCount: 1, closeRatePct: 50 });
    expect(all.json.quotations[0]).toEqual({
      docNo: 'QT2612-0001', date: '2026-12-05', status: 'DEPOSITED', customer: 'บริษัท เอ จำกัด', project: 'งานเลี้ยง 20 ธ.ค. 69', grandTotal: 50000, depositAmount: 15000,
      salesName: 'บี', origin: 'chat', channel: 'LINE IRIS', crmCustomerId: 'U123__Line_IRIS', crmCustomerName: 'คุณสมชาย งานบวช', jobDate: '2026-12-20', daysUntilJob: 6, daysSinceQuote: 9, validUntil: null, externalRef: null,
    });
    expectClean(all.text);
    expect(all.text).not.toContain('0812345678');
    expect((await call('list_quotations', { status: 'PENDING' })).json.quotations.map((q: any) => q.docNo)).toEqual(['QT2612-0003']);
    expect((await call('list_quotations', { from: '2026-12-06', to: '2026-12-31' })).json.totals.count).toBe(1);
    expect((await call('list_quotations', { source: 'manual' })).json.totals.count).toBe(1);
    expect((await call('list_quotations', { salesName: 'ซี' })).json.totals.count).toBe(1);
    expect((await call('list_quotations', { search: 'บริษัท เอ', limit: 1 })).json).toMatchObject({ returned: 1, hasMore: true });
    expect((await call('list_quotations', { from: '2026-12-31', to: '2026-12-01' })).isError).toBe(true);
  });

  it('detail has items and amounts (comma strings parsed), no address / payment info / share link', async () => {
    const { call } = await connect(fakeData(), ADMIN);
    const r = await call('get_quotation', { docNo: ' QT2612-0001 ' });
    expect(r.json).toMatchObject({
      docNo: 'QT2612-0001', status: 'DEPOSITED', project: 'งานเลี้ยง 20 ธ.ค. 69', subtotal: 46728.97, vatAmount: 3271.03, grandTotal: 50000, netTotal: 50000, depositAmount: 15000,
      internalNotes: 'ลูกค้าโอนเข้า [เลขบัญชี/เลขอ้างอิง]',
      items: [{ description: 'บุฟเฟ่ต์', detail: '50 ท่าน', quantity: 50, unit: 'ท่าน', unitPrice: 934.58, amount: 46728.97 }],
    });
    expectClean(r.text);
    expect(await call('get_quotation', { docNo: 'QT-NOPE' })).toMatchObject({ isError: true, text: 'ไม่พบใบเสนอราคา QT-NOPE' });
  });

  it('summarises sales by status, sales person, channel and origin', async () => {
    const { call } = await connect(fakeData(), ADMIN);
    const r = await call('get_sales_summary', { from: '2026-12-01', to: '2026-12-31' });
    expect(r.json.total).toEqual({ count: 2, total: 70000, depositedCount: 1, depositedTotal: 50000, rejectedCount: 0, openCount: 1, openTotal: 20000, closeRatePct: 50 });
    expect(r.json.bySales.map((b: any) => [b.key, b.total])).toEqual([['บี', 50000], ['ซี', 20000]]);
    expect(r.json.byOrigin.map((b: any) => b.key)).toEqual(['chat', 'manual']);
    expect((await call('get_sales_summary', { from: '2025-01-01', to: '2026-12-31' })).isError).toBe(true);
    expect(summarizeQuotations([]).total).toMatchObject({ count: 0, closeRatePct: 0 });
  });
});

describe('deposits and bookings', () => {
  it('reports slip totals per Bangkok day and bank, with the slip list only on request', async () => {
    const data = fakeData();
    const { call } = await connect(data, ADMIN);
    const r = await call('get_deposit_report', { from: '2026-12-01', to: '2026-12-31' });
    expect(data.calls.slips[0]).toEqual([new Date('2026-11-30T17:00:00Z'), new Date('2026-12-31T16:59:59.999Z')]);
    expect(r.json).toMatchObject({
      slipCount: 2, totalAmount: 15000, slipsWithoutAmount: 1, confirmedAsQuotationDeposit: { count: 1, amount: 15000 },
      byDay: [{ date: '2026-12-06', count: 1, amount: 15000 }, { date: '2026-12-07', count: 1, amount: 0 }],
      byBank: [{ bank: 'กสิกรไทย', count: 1, amount: 15000 }, { bank: 'ไม่ระบุ', count: 1, amount: 0 }],
    });
    expect(r.json.slips).toBeUndefined();
    const withList = await call('get_deposit_report', { from: '2026-12-01', to: '2026-12-31', includeSlips: true });
    expect(withList.json.slips[0]).toEqual({ detectedAt: '2026-12-06 11:00', amount: 15000, bank: 'กสิกรไทย', matchedQuotation: 'QT2612-0001', customerId: 'U123__Line_IRIS', customerName: 'คุณสมชาย งานบวช' });
    expectClean(withList.text);
    expect((await call('get_deposit_report', { from: '2026-11-01', to: '2026-12-31', includeSlips: true })).isError).toBe(true);
    expect((await call('get_deposit_report', { from: '2026-01-01', to: '2026-12-31' })).isError).toBe(true);
  });

  it('lists bookings without tax id, billing address or full phone', async () => {
    const data = fakeData();
    const { call } = await connect(data, ADMIN);
    const r = await call('list_bookings', { status: 'NEW', eventFrom: '2026-12-01' });
    expect(data.calls.bookings[0]).toEqual([{ status: 'NEW', eventFrom: '2026-12-01' }, 51]);
    expect(r.json.bookings[0]).toMatchObject({ code: 'TB-261201-001', eventDate: '2026-12-25', area: 'บางละมุง ชลบุรี', estimatedTotal: 35000, depositAmount: 5000, phone: 'xxx-xxx-2222', note: 'โทรกลับ 0891112222', quotationDocNo: 'QT2612-0002', createdAt: '2026-12-01 12:00' });
    expectClean(r.text);
  });
});

describe('errors', () => {
  it('does not leak internal error details', async () => {
    const { call } = await connect(fakeData({ searchCustomers: async () => { throw new Error('connect ECONNREFUSED postgres://user:pw@db:5432'); } }), ADMIN);
    const r = await call('search_customers', {});
    expect(r.isError).toBe(true);
    expect(r.text).not.toContain('postgres');
  });
});
