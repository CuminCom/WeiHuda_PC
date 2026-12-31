/** Worker ABI: exports memory, alloc(length), plugin_start(), and on_host_message(ptr,length). */
type RuntimeStart={protocol:1;type:'runtime.start';pluginId:string;grantedCapabilities:string[];input?:unknown;wasmBytes:ArrayBuffer};
type RuntimeUi={protocol:1;type:'runtime.ui';event:unknown};
let instance:WebAssembly.Instance|undefined; let memory:WebAssembly.Memory|undefined;
const decoder=new TextDecoder(); const encoder=new TextEncoder();
function emit(ptr:number,length:number){if(!memory||length<0||length>1_000_000)return;try{const text=decoder.decode(new Uint8Array(memory.buffer,ptr,length));const message=JSON.parse(text);postMessage(message);}catch{postMessage({protocol:1,type:'plugin.error',code:'ABI_INVALID_MESSAGE',message:'插件产生了无效消息。'});}}
function readInput(ptr:number,capacity:number){if(!memory||capacity<=0)return 0;const bytes=encoder.encode(JSON.stringify(startInput??null));if(bytes.length>capacity||ptr<0||ptr+bytes.length>memory.buffer.byteLength)return 0;new Uint8Array(memory.buffer,ptr,bytes.length).set(bytes);return bytes.length;}
let startInput:unknown;
function writeOutput(ptr:number,length:number){if(!memory||ptr<0||length<0||length>1_000_000||ptr+length>memory.buffer.byteLength)return 0;return length;}
self.onmessage=async(event:MessageEvent<RuntimeStart|RuntimeUi>)=>{
  const message=event.data;
  if(message.protocol!==1)return;
  if(message.type==='runtime.ui'){
    try {
      dispatch(message.event);
      postMessage({protocol:1,type:'runtime.dispatched'});
    } catch (error) {
      postMessage({protocol:1,type:'plugin.error',code:'WASM_EVENT_FAILED',message:error instanceof Error?error.message:'插件响应操作失败。'});
    }
    return;
  }
  if(message.type!=='runtime.start')return;
  try{
    startInput=message.input;
    const imports:WebAssembly.Imports={whuda_host:{emit,read_input:readInput,write_output:writeOutput}};
    const result=await WebAssembly.instantiate(message.wasmBytes,imports); instance=result instanceof WebAssembly.Instance?result:result.instance;
    const exportedMemory=instance.exports.memory; if(!(exportedMemory instanceof WebAssembly.Memory))throw new Error('Wasm 必须导出 memory。'); memory=exportedMemory;
    const start=instance.exports.plugin_start;if(typeof start!=='function')throw new Error('Wasm 缺少 plugin_start 入口。');
    (start as ()=>void)();
  }catch(error){postMessage({protocol:1,type:'plugin.error',code:'WASM_START_FAILED',message:error instanceof Error?error.message:'Wasm 插件启动失败。'});}
};
function dispatch(value:unknown){if(!instance||!memory)return;const handler=instance.exports.on_host_message,alloc=instance.exports.alloc;if(typeof handler!=='function'||typeof alloc!=='function')return;const bytes=encoder.encode(JSON.stringify(value));const ptr=(alloc as (size:number)=>number)(bytes.length);if(ptr<0||ptr+bytes.length>memory.buffer.byteLength)return;new Uint8Array(memory.buffer,ptr,bytes.length).set(bytes);(handler as (ptr:number,length:number)=>void)(ptr,bytes.length);}
