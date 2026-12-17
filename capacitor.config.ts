import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.finpulse.app',
  appName: 'FinPulse',
  webDir: 'dist-mobile',
  backgroundColor: '#090D16',
  android: {
    allowMixedContent: false,
  },
};

export default config;
