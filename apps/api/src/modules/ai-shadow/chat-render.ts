/** One chat message as plain text for an AI prompt: its text, or a placeholder for media. */
export function renderChatMessage(m: { text: string | null; mediaType: string | null }): string {
  if (m.text && m.text.trim()) return m.text.trim().slice(0, 1500);
  return m.mediaType ? `[${m.mediaType === 'IMAGE' ? 'รูปภาพ' : m.mediaType === 'VIDEO' ? 'วิดีโอ' : m.mediaType === 'STICKER' ? 'สติกเกอร์' : 'ไฟล์'}]` : '[ข้อความว่าง]';
}
