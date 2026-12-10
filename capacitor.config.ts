import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'cn.bangnote.wechatchapter',
  appName: '稿序',
  webDir: 'dist-app',
  plugins: {
    SplashScreen: { launchShowDuration: 1800, backgroundColor: '#f5f5f7', showSpinner: false },
  },
  server: {
    androidScheme: 'https',
  },
  android: { backgroundColor: '#f5f5f7' },
};

export default config;
