// Shared by the website and the private command-line setup.
export function gmailTransport(user, password) {
  const pass = password?.replace(/\s/g, "");
  if (!user || !/^[a-z0-9_+.-]+@(?:[a-z0-9-]+\.)+[a-z]{2,63}$/i.test(user) ||
      user.length > 254 || /\.(example|invalid|test|localhost)$/i.test(user))
    throw new RangeError("Enter a real Gmail or Google Workspace sender address.");
  if (!pass || !/^[a-zA-Z0-9]{16}$/.test(pass))
    throw new RangeError("Use the 16-character Google app password, not your normal password.");
  return {
    host: "smtp.gmail.com", port: 465, secure: true,
    auth: { user, pass }, family: 4,
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
    disableFileAccess: true, disableUrlAccess: true,
  };
}

export function publicOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw new RangeError("Set APP_ORIGIN to the website address first."); }
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/" ||
      !(url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port)))
    throw new RangeError("APP_ORIGIN must be an HTTPS website origin or http://127.0.0.1:PORT for local testing.");
  return url.origin;
}

export function replaceSettings(current, values) {
  const keys = new Set(Object.keys(values));
  const kept = current.replace(/^\uFEFF/, "").split(/\r?\n/).filter(line => {
    const match = line.match(/^\s*(?:export\s+)?([A-Z_]+)\s*=/);
    return !match || !keys.has(match[1]);
  }).join("\n").trimEnd();
  return kept + "\n" + Object.entries(values).map(([key, value]) => key + "=" + value).join("\n") + "\n";
}
