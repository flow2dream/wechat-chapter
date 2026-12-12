import { useEffect, useState } from 'react';

// 只用于读取。用户操作可以替换旧请求，轮询需要等正在进行的读取结束。
export function createReadRequest() {
  let current;
  function cancel() {
    current?.abort();
    current = null;
  }
  function start(silent = false) {
    if (silent && current) return null;
    cancel();
    const controller = new AbortController();
    current = controller;
    return {
      signal: controller.signal,
      finish() {
        if (current !== controller) return false;
        current = null;
        return true;
      },
    };
  }
  return { start, cancel };
}

export function useReadRequest() {
  const [request] = useState(createReadRequest);
  useEffect(() => request.cancel, [request]);
  return request;
}
