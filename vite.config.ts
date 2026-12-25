import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
export default defineConfig(({mode})=>{
  const env=loadEnv(mode,process.cwd(),'');
  const api=`http://127.0.0.1:${env.PORT || process.env.PORT || 4310}`;
  return {plugins:[react()],server:{port:5173,strictPort:true,fs:{deny:['.env','.env.*','*.{crt,pem}','**/.git/**','**/.data/**',resolve(env.QA_DATA_DIR||process.env.QA_DATA_DIR||'.data')+'/**']},proxy:{'/api':api,'/artifacts':api,'/demo':api}}};
});
