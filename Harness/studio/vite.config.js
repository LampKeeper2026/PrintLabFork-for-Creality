import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({plugins:[react()],json:{stringify:true},server:{proxy:{'/api':'http://127.0.0.1:8018'}},build:{rollupOptions:{output:{manualChunks:{three:['three'],react:['react','react-dom'],markdown:['react-markdown']}}}}});
