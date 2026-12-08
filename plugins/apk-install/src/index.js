import { registerPlugin } from '@capacitor/core';

const ApkInstall = registerPlugin('ApkInstall');

/** 下载完整安装包并打开系统的覆盖安装确认。 */
export function installApk(url, onProgress) {
  let handle = null;
  if (onProgress) {
    handle = ApkInstall.addListener('progress', onProgress);
  }
  return ApkInstall.install({ url }).finally(async () => {
    const listener = await handle;
    listener?.remove?.();
  });
}
