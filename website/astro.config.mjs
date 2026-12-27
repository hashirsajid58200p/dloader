import { defineConfig } from 'astro/config';
import react from '@astrojs/react';

export default defineConfig({
  site: process.env.SITE_URL || 'https://hashirsajid58200p.github.io',
  output: 'static',
  integrations: [react()],
  build: {
    assets: '_astro',
  },
});
