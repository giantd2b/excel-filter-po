import type {
  BookingPreset,
  BookingPackageInfo,
  BookingAddonInfo,
  BookingPackageLine,
  BookingMonkOption,
  BookingMonkTransportOption,
} from "@/lib/api-service";

/** Booking-form choices shared by the booking-link and AI-quotation modals (ids match booking/src/data/packages.ts). */

/** Fallbacks when /bookings/pricing is unreachable (ids match booking/src/data/packages.ts). */
export const FALLBACK_PACKAGES: BookingPackageInfo[] = [
  { id: "ceremony", name: "พิธีสงฆ์ แพ็กเกจงานบุญ (ไม่มีแขก)", kind: "ceremony", line: "merit" },
  { id: "ceremony-prime", name: "PRIME พิธีสงฆ์ครบวงจร (ไม่มีแขก)", kind: "ceremony", line: "merit", includedAddons: ["drape"] },
  { id: "full", name: "ครบวงจร", kind: "full", line: "merit" },
  { id: "full-plus", name: "ครบวงจร พลัส", kind: "full", line: "merit" },
  { id: "prime", name: "PRIME ครบวงจร", kind: "full", line: "merit", includedAddons: ["drape"] },
  { id: "buffet-standard", name: "บุฟเฟต์อาหารไทย แพคเกจเริ่มต้น", kind: "catering", line: "buffet", unit: "guest", minCount: 40 },
  { id: "buffet-premium", name: "บุฟเฟต์อาหารไทย แพคเกจพรีเมียม", kind: "catering", line: "buffet", unit: "guest", minCount: 40 },
  { id: "chinese-2000", name: "โต๊ะจีน 2,000 (8 อย่าง)", kind: "catering", line: "chinese", unit: "table", minCount: 10, courses: 8, smallOrder: { below: 15, fee: 200 } },
  { id: "chinese-2300", name: "โต๊ะจีน 2,300 (9 อย่าง)", kind: "catering", line: "chinese", unit: "table", minCount: 10, courses: 9, smallOrder: { below: 15, fee: 200 } },
  { id: "chinese-2600", name: "โต๊ะจีน 2,600 (10 อย่าง)", kind: "catering", line: "chinese", unit: "table", minCount: 10, courses: 10, smallOrder: { below: 15, fee: 200 } },
];
export const FALLBACK_ADDONS: BookingAddonInfo[] = [
  { id: "stage", label: "เวทีพระ", price: 5000, lines: ["merit"] },
  { id: "tent", label: "เต็นท์ใหญ่เพิ่ม 1 หลัง (5x12)", price: 3000, multi: true, lines: ["merit"] },
  { id: "tentSmall", label: "เต็นท์เล็กเพิ่ม 1 หลัง (3x3)", price: 500, multi: true, lines: ["merit"] },
  { id: "drape", label: "โยงผ้าประดับเพิ่ม", price: 1000, lines: ["merit"] },
  { id: "almsround", label: "ชุดตักบาตร", price: 500, lines: ["merit"] },
  { id: "drinks", label: "เครื่องดื่ม", price: 250, perUnit: "table", lines: ["chinese"] },
];
export const LINE_LABELS: Record<BookingPackageLine, string> = { merit: "งานบุญ", buffet: "บุฟเฟต์อาหารไทย", chinese: "โต๊ะจีน" };
/** the three things sales can offer — picking one filters the package list and every field below */
export const LINE_CHOICES: { line: BookingPackageLine; icon: string; label: string; hint: string }[] = [
  { line: "merit", icon: "🙏", label: "พิธีสงฆ์ / งานบุญ", hint: "นิมนต์พระ + เลี้ยงแขก (หรือไม่มีแขก)" },
  { line: "buffet", icon: "🍛", label: "บุฟเฟต์อย่างเดียว", hint: "อาหารไทยต่อท่าน ไม่มีพิธี" },
  { line: "chinese", icon: "🥢", label: "โต๊ะจีนอย่างเดียว", hint: "ต่อโต๊ะ 8 ท่าน ไม่มีพิธี" },
];
/** package the form jumps to when sales switches line (mirrors the storefront defaults) */
export const LINE_FIRST: Record<BookingPackageLine, string> = { merit: "full", buffet: "buffet-standard", chinese: "chinese-2300" };
/** select value that reveals the free-text occasion input */
export const CUSTOM_OCCASION = "__custom__";
export const OCCASIONS = ["ทำบุญขึ้นบ้านใหม่", "ทำบุญบริษัท / เปิดกิจการ", "ทำบุญวันเกิด", "ทำบุญอุทิศส่วนกุศล", "ทำบุญบ้าน / ครบรอบ", "งานอื่น ๆ"];
export const CATERING_OCCASIONS = ["งานเลี้ยงบริษัท / สัมมนา", "งานแต่งงาน", "งานบวช", "งานศพ", "งานเลี้ยงรุ่น / ครอบครัว", "งานอื่น ๆ"];
export const TIME_SLOTS = [
  { v: "", label: "ให้ลูกค้าเลือก" },
  { v: "เช้า 07.00-07.30 น.", label: "ทำบุญเช้า 07.00-07.30 น." },
  { v: "เพล 10.00-10.30 น.", label: "ถวายเพล 10.00-10.30 น." },
];
export const CATERING_TIME_SLOTS = [
  { v: "", label: "ให้ลูกค้าเลือก" },
  { v: "เที่ยง 11.00-13.00 น.", label: "มื้อเที่ยง 11.00-13.00 น." },
  { v: "เย็น 17.00-19.00 น.", label: "มื้อเย็น 17.00-19.00 น." },
];
export const DISH_COUNTS = [5, 6, 7, 8];
/** Fallbacks only — the live list (with the current discounts) comes from /bookings/pricing. */
export const FALLBACK_MONK_OPTIONS: BookingMonkOption[] = [
  { monks: 9, discount: 0, note: "นิยมที่สุด" },
  { monks: 5, discount: 1500 },
  { monks: 7, discount: 750 },
  { monks: 3, discount: 1500 },
];
export const FALLBACK_MONK_TRANSPORT: BookingMonkTransportOption[] = [
  { id: "team", label: "ทีมงานนิมนต์และรับ-ส่งพระให้", sub: "รวมในแพ็กเกจแล้ว", selfInvite: false, selfTransport: false },
  { id: "invite", label: "นิมนต์พระเอง ทีมงานรับ-ส่งพระให้", sub: "ไป-กลับ ไม่เกิน 20 กม.", selfInvite: true, selfTransport: false },
  { id: "self", label: "นิมนต์และรับ-ส่งพระเอง", sub: "ลด 1,000", selfInvite: true, selfTransport: true },
];

/** Drop empty optional strings so the API validators see undefined, not "". dishCount only travels for buffet catering. */
export function cleanPreset(p: BookingPreset, pkg?: BookingPackageInfo): BookingPreset {
  return {
    ...p,
    dishCount: pkg?.kind === "catering" && pkg.unit === "guest" ? p.dishCount ?? 6 : undefined,
    occasion: p.occasion?.trim() || undefined,
    eventDate: p.eventDate || undefined,
    timeSlot: p.timeSlot || undefined,
    note: p.note?.trim() || undefined,
    wantVat: typeof p.wantVat === "boolean" ? p.wantVat : undefined,
    depositAmount: typeof p.depositAmount === "number" ? p.depositAmount : undefined,
    amphoe: p.amphoe?.trim() || undefined,
    province: p.province?.trim() || undefined,
  };
}
