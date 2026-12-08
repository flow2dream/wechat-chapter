import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'cn.bangnote.wechatchapter',
  appName: '稿序',
  webDir: 'dist-app',
  plugins: {
    SplashScreen: { launchShowDuration: 1800, backgroundColor: '#f4f6f8', showSpinner: false },
  },
  server: {
    androidScheme: 'https',
  },
  android: { backgroundColor: '#f4f6f8' },
};

export default config;
