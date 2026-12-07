import {createRoot} from 'react-dom/client';
import App from './App';
import './styles.css';
createRoot(document.getElementById('root')!).render(<App/>);
// Tauri denies arbitrary popups. Open only explicit, native-allowlisted public references.
import {invoke,isTauri} from '@tauri-apps/api/core';
if(isTauri())document.addEventListener('click',e=>{
 const a=e.target instanceof Element?e.target.closest<HTMLAnchorElement>('a[target="_blank"]'):null;
 if(!a)return; e.preventDefault(); void invoke('open_reference',{url:a.href}).catch(()=>window.alert('无法打开此来源。请复制页面上的来源地址，在浏览器中查看。'));
});
