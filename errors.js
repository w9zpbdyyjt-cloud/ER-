export class AppError extends Error {
  constructor(ar, en, status = 400) {
    super(en);
    this.ar = ar;
    this.en = en;
    this.status = status;
  }
  text(lang) { return lang === 'en' ? this.en : this.ar; }
}

export const log = {
  info: (...a) => console.log(new Date().toISOString(), 'INFO', ...a),
  warn: (...a) => console.warn(new Date().toISOString(), 'WARN', ...a),
  error: (where, err) => console.error(new Date().toISOString(), 'ERROR', where, err?.stack || err),
};

/** Turns any error (ours, Discord's, database) into a safe user-facing AppError. */
export function toAppError(err) {
  if (err instanceof AppError) return err;
  if (err?.code === 50013 || err?.code === 50001) {
    return new AppError('البوت لا يملك الصلاحية الكافية لتنفيذ هذا الإجراء.', 'The bot is missing permissions for this action.', 403);
  }
  if (err?.code === 10007 || err?.code === 10013) return new AppError('العضو غير موجود.', 'Member not found.', 404);
  if (err?.code === 10003) return new AppError('القناة غير موجودة.', 'Channel not found.', 404);
  if (err?.code === 50035) return new AppError('رفض Discord البيانات المرسلة (قيمة غير صالحة).', 'Discord rejected the data (invalid value).', 400);
  log.error('unexpected', err);
  return new AppError('حدث خطأ غير متوقع. تم تسجيله.', 'An unexpected error occurred. It has been logged.', 500);
}

/** Wraps an event listener so a failure is logged instead of crashing the process. */
export const safe = (name, fn) => async (...args) => {
  try { await fn(...args); } catch (err) { log.error(name, err); }
};
