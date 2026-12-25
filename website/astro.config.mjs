import { defineConfig } from 'astro/config';
import react from '@astrojs/react';

export default defineConfig({
  site: 'https://dloader.app',
  output: 'static',
  integrations: [react()],
  build: {
    assets: '_astro',
  },
});
