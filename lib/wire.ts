// How data travels between the backend and the frontend.
// Plain JSON loses dates and file bytes, so both are tagged on the way out
// and turned back into Date and Buffer on the way in.
// frontend/lib/wire.ts and backend/lib/wire.ts are identical. Change both together.
export function pack(value: unknown) {
  return JSON.stringify(value ?? null, function (key, v) {
    const raw = (this as Record<string, unknown>)[key];
    if (raw instanceof Date) return { $date: raw.toISOString() };
    if (Buffer.isBuffer(raw)) return { $bytes: raw.toString("base64") };
    return v;
  });
}
export function unpack<T>(text: string): T {
  return JSON.parse(text, (_key, v) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const keys = Object.keys(v);
      if (keys.length === 1 && typeof v.$date === "string") return new Date(v.$date);
      if (keys.length === 1 && typeof v.$bytes === "string")
        return Buffer.from(v.$bytes, "base64");
    }
    return v;
  });
}
