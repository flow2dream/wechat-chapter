import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'cn.bangnote.wechatchapter',
  appName: '稿序数据台',
  webDir: 'dist',
  plugins: {
    SplashScreen: { launchShowDuration: 1800, backgroundColor: '#202d26', showSpinner: false },
  },
  server: {
    androidScheme: 'https',
    allowNavigation: ['*'],
  },
  android: { backgroundColor: '#202d26' },
};

export default config;
