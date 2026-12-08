import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'cn.bangnote.wechatchapter',
  appName: '稿序',
  webDir: 'dist-app',
  plugins: {
    SplashScreen: { launchShowDuration: 1800, backgroundColor: '#f4f6f8', showSpinner: false },
  },
  server: {
    // 壳只负责打开线上 App 前端。更新按钮替换的是 /app/ 这套页面，不重建服务。
    url: 'https://bangnote.cn/app/',
    androidScheme: 'https',
    allowNavigation: ['https://bangnote.cn'],
  },
  android: { backgroundColor: '#f4f6f8' },
};

export default config;
