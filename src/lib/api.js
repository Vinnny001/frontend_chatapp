import { API_URL } from './config.js';

let token = null;
let onUnauthorized = () => {};

export const setApiToken = (t) => (token = t);
export const getApiToken = () => token;
export const setUnauthorizedHandler = (fn) => (onUnauthorized = fn);

export class ApiError extends Error {
  constructor(status, message, errors, code) {
    super(message);
    this.status = status;
    this.errors = errors;
    this.code = code; // the server's machine-readable reason (e.g. recipient_not_opted_in)
  }
}

export async function api(path, { method = 'GET', body, headers: extra } = {}) {
  const headers = { ...extra };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let res;
  try {
    res = await fetch(API_URL + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'Cannot reach the server. Check your connection.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // (data.code says why: 'expired', 'signed-out', 'revoked'...)
    if (res.status === 401 && token) onUnauthorized(data.code);
    throw new ApiError(res.status, data.message || `Request failed (${res.status})`, data.errors, data.code);
  }
  return data;
}

/** A file from the API (a statement or report): → File, named by the server. */
export async function apiFile(path, fallbackName = 'download') {
  let res;
  try {
    res = await fetch(API_URL + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  } catch {
    throw new ApiError(0, 'Cannot reach the server. Check your connection.');
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && token) onUnauthorized(data.code);
    throw new ApiError(res.status, data.message || `Request failed (${res.status})`, data.errors, data.code);
  }
  const blob = await res.blob();
  const name = res.headers.get('X-Filename') || fallbackName;
  return new File([blob], name, { type: blob.type || 'application/octet-stream' });
}

/** Saves a file to the computer (browser download). */
export function saveFile(file) {
  const url = URL.createObjectURL(file);
  const a = Object.assign(document.createElement('a'), { href: url, download: file.name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Uploads one file with progress reporting. Resolves to { url, name, size, mime }. */
export function uploadFile(file, { onProgress, name } = {}) {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('file', file, name || file.name);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_URL}/api/uploads`);
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* non-JSON error page */
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new ApiError(xhr.status, data.message || 'Upload failed'));
    };
    xhr.onerror = () => reject(new ApiError(0, 'Upload failed. Check your connection.'));
    xhr.send(form);
  });
}
