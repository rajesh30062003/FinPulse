import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.finpulse.app',
  appName: 'FinPulse',
  webDir: 'dist-mobile',
  backgroundColor: '#090D16',
  android: {
    allowMixedContent: false,
  },
  plugins: {
    LocalNotifications: {
      smallIcon: 'ic_stat_finpulse',
      iconColor: '#4F46E5',
    },
  },
};

export default config;
