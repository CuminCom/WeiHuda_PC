import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import {readFileSync} from 'node:fs';

const preview = process.env.VITE_ENROLLMENT_PREVIEW === '1';
const livePreview = preview && process.env.VITE_ENROLLMENT_LIVE_PREVIEW === "1";
const catalog = preview ? readFileSync('enrollment-preview/courses.json','utf8') : 'null';

export default defineConfig({
  define:{__ENROLLMENT_PREVIEW__:preview,__ENROLLMENT_LIVE_PREVIEW__:livePreview,__ENROLLMENT_CATALOG__:catalog},
  plugins:[react()],
  server:{port:1420,strictPort:true,host:'127.0.0.1'},
  clearScreen:false
});
