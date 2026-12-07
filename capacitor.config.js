// @ts-check
// Capacitor 配置文件（JS 版本，无需 TypeScript 依赖）
// 项目 package.json 是 "type": "module"，所以用 export default

/** @type {import('@capacitor/cli/dist/declarations/src/config').CapacitorConfig} */
const config = {
  appId: 'cn.bangnote.wechatchapter',
  appName: '稿序数据台',
  webDir: 'dist',
  plugins: {
    SplashScreen: { launchShowDuration: 2000, backgroundColor: '#202d26', showSpinner: false },
  },
  server: {
    androidScheme: 'https',
    allowNavigation: ['*'],
  },
  android: { backgroundColor: '#202d26' },
};

export default config;
