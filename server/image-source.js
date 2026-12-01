// 从 base64 / https URL 解析 PNG/JPEG 二进制，供 MCP 与 JSON 导入接口复用。

function validateHttpsImageUrl(value) {
  let url;
  try { url = new URL(String(value ?? '').trim()); }
  catch { throw new Error('图片地址无效'); }
  if (url.protocol !== 'https:') throw new Error('图片地址必须使用 https');
  if (url.username || url.password) throw new Error('图片地址不允许包含账号信息');
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const privateHost = host === 'localhost' || host.endsWith('.local') || host === '::1'
    || /^(127\.|10\.|192\.168\.|169\.254\.)/.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  if (privateHost) throw new Error('不允许导入本机或内网图片');
  return url;
}

function isPng(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length >= 8
    && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
}

function isJpeg(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length >= 3
    && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255;
}

function assertPngOrJpeg(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) throw new Error('图片须为 8MB 以内的 PNG/JPEG');
  if (buffer.length > 8 * 1024 * 1024) throw new Error('图片须为 8MB 以内的 PNG/JPEG');
  if (!isPng(buffer) && !isJpeg(buffer)) throw new Error('仅接受 PNG/JPEG 图片');
  return buffer;
}

/** 读取 PNG/JPEG 宽高；损坏或不支持的结构会抛错。 */
export function readImageDimensions(buffer) {
  assertPngOrJpeg(buffer);
  if (isPng(buffer)) {
    if (buffer.length < 24 || buffer.subarray(12, 16).toString('ascii') !== 'IHDR') {
      throw new Error('PNG 图片损坏，无法读取尺寸');
    }
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20), format: 'png' };
  }
  // JPEG：扫描 SOF0/SOF2 标记拿宽高。
  let offset = 2;
  while (offset + 9 < buffer.length) {
    if (buffer[offset] !== 0xff) { offset += 1; continue; }
    const marker = buffer[offset + 1];
    if (marker === 0xd9 || marker === 0xda) break;
    const size = buffer.readUInt16BE(offset + 2);
    if (size < 2 || offset + 2 + size > buffer.length) break;
    if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
      return {
        height: buffer.readUInt16BE(offset + 5),
        width: buffer.readUInt16BE(offset + 7),
        format: 'jpeg',
      };
    }
    offset += 2 + size;
  }
  throw new Error('JPEG 图片损坏，无法读取尺寸');
}

/**
 * 封面额外校验：微信永久素材会拒绝过小/损坏图（常见 40113）。
 * 建议 900×500；硬门槛避免 1×1 冒烟图进入封面库。
 */
export function assertCoverImage(buffer, { minWidth = 200, minHeight = 170 } = {}) {
  assertPngOrJpeg(buffer);
  const { width, height, format } = readImageDimensions(buffer);
  if (width < minWidth || height < minHeight) {
    throw new Error(`封面过小（${width}×${height}），至少 ${minWidth}×${minHeight}，建议 900×500 的 ${format.toUpperCase()}`);
  }
  return { buffer, width, height, format };
}

export function decodeBase64Image(imageBase64) {
  const text = String(imageBase64 ?? '').trim();
  if (!text) throw new Error('缺少图片 base64');
  const match = text.match(/^data:image\/(png|jpeg|jpg);base64,(.+)$/i);
  const raw = match ? match[2] : text.replace(/\s+/g, '');
  let buffer;
  try { buffer = Buffer.from(raw, 'base64'); }
  catch { throw new Error('图片 base64 无效'); }
  if (!buffer.length) throw new Error('图片 base64 无效');
  return assertPngOrJpeg(buffer);
}

async function downloadHttpsImage(rawUrl, { fetchImpl = fetch, timeoutMs = 15_000 } = {}) {
  let current = validateHttpsImageUrl(rawUrl);
  for (let hop = 0; hop < 4; hop += 1) {
    const response = await fetchImpl(current, {
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Accept: 'image/png,image/jpeg,image/*' },
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers?.get('location');
      if (!location) throw new Error('图片跳转缺少目标地址');
      current = validateHttpsImageUrl(new URL(location, current).href);
      continue;
    }
    if (!response.ok) throw new Error(`图片下载失败（HTTP ${response.status}）`);
    const declared = Number(response.headers?.get('content-length') ?? 0);
    if (declared > 8 * 1024 * 1024) throw new Error('图片须为 8MB 以内的 PNG/JPEG');
    const buffer = Buffer.from(await response.arrayBuffer());
    return assertPngOrJpeg(buffer);
  }
  throw new Error('图片跳转次数过多，已取消导入');
}

/** 解析 imageBase64 或 imageUrl，二者必填其一。 */
export async function resolveImageBuffer({ imageBase64 = '', imageUrl = '', fetchImpl = fetch, timeoutMs = 15_000 } = {}) {
  const base64 = String(imageBase64 ?? '').trim();
  const url = String(imageUrl ?? '').trim();
  if (base64 && url) throw new Error('请只提供 imageBase64 或 imageUrl 之一');
  if (!base64 && !url) throw new Error('请提供 imageBase64 或 imageUrl');
  if (base64) return decodeBase64Image(base64);
  return downloadHttpsImage(url, { fetchImpl, timeoutMs });
}
