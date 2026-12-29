// Kanaldagi «🛒 Olaman» havolasi: startapp=p_<slug> -> o'sha telefon sahifasi
export function startPath(param?: string | null) {
  return param && /^p_[a-z0-9-]+$/.test(param) ? `/phones/${param.slice(2)}` : null;
}
