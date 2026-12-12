import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'cn.bangnote.wechatchapter',
  appName: '稿序',
  webDir: 'dist-app',
  plugins: {
    SplashScreen: { launchShowDuration: 1800, backgroundColor: '#faf9f5', showSpinner: false },
  },
  server: {
    androidScheme: 'https',
  },
  android: { backgroundColor: '#faf9f5' },
};

export default config;
