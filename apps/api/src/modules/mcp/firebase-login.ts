import axios from 'axios';

/**
 * ตรวจอีเมล/รหัสผ่านของบัญชี IRIS CRM (Firebase Auth) จากฝั่ง server — ใช้บนหน้ายืนยันการเชื่อมต่อ MCP เท่านั้น
 * คืน uid เมื่อถูกต้อง, null เมื่อผิด/บัญชีถูกปิด (ไม่บอกว่าผิดเพราะอะไร)
 * Web API key ส่งผ่าน header ไม่ใส่ใน URL; ไม่เก็บและไม่ log รหัสผ่านหรือ token ที่ Firebase ตอบกลับ
 */
export type PasswordVerifier = (email: string, password: string, apiKey: string) => Promise<string | null>;

export const verifyFirebasePassword: PasswordVerifier = async (email, password, apiKey) => {
  const res = await axios.post(
    'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword',
    { email, password, returnSecureToken: false },
    { headers: { 'X-Goog-Api-Key': apiKey }, timeout: 10_000, validateStatus: () => true },
  );
  if (res.status === 200 && typeof res.data?.localId === 'string' && res.data.localId) return res.data.localId;
  // 400 = อีเมล/รหัสผ่านผิด หรือบัญชีถูกปิด; อย่างอื่น = ระบบยืนยันตัวตนมีปัญหา (ให้ผู้เรียกแสดงข้อความต่างกัน)
  if (res.status === 400) return null;
  throw new Error(`firebase sign-in unavailable (${res.status})`);
};
