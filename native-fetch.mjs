// 使用服务器已有 Python 标准 HTTP 客户端；凭证与请求体仅通过标准输入传递。
import {spawn} from 'node:child_process';
const worker=String.raw`
import json,sys,urllib.request,urllib.error
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):return None
try:
    data=json.loads(sys.stdin.buffer.read(80000000))
    request=urllib.request.Request(data['url'],data=data['body'].encode('utf-8') if data['body'] is not None else None,headers=data['headers'],method=data['method'])
    try:response=urllib.request.build_opener(NoRedirect).open(request,timeout=600)
    except urllib.error.HTTPError as error:response=error
    with response:
        sys.stdout.buffer.write((json.dumps({'status':response.status,'headers':list(response.headers.items())})+'\n').encode('utf-8'))
        sys.stdout.buffer.flush()
        while True:
            chunk=response.read(65536)
            if not chunk:break
            sys.stdout.buffer.write(chunk);sys.stdout.buffer.flush()
except Exception as error:
    sys.stderr.write(type(getattr(error,'reason',error)).__name__.upper())
    sys.exit(1)
`;
const failure=code=>Object.assign(new TypeError('上游请求传输失败。'),{cause:{code}});

export function createNativeFetch({allowedOrigin='https://api.openai.com',allowTarget,maxResponseBytes=32*1024*1024,environment=process.env}={}){
  return async function nativeFetch(url,options={}){
    const target=new URL(url);
    const allowed=typeof allowTarget==='function'
      ? Boolean(!target.username&&!target.password&&!target.hash&&allowTarget(target))
      : Boolean(target.origin===allowedOrigin&&!target.username&&!target.password&&!target.hash&&(allowedOrigin!=='https://api.openai.com'||target.pathname.startsWith('/v1/')));
    if(!allowed)throw failure('NATIVE_DESTINATION_REJECTED');
    const method=options.method||'GET';
    if(!['GET','POST'].includes(method))throw failure('NATIVE_METHOD_REJECTED');
    if(options.signal?.aborted)throw options.signal.reason;
    if(options.body!==undefined&&(typeof options.body!=='string'||Buffer.byteLength(options.body)>64*1024*1024))throw failure('NATIVE_BODY_REJECTED');
    const input=JSON.stringify({url:target.href,method,headers:Object.fromEntries(new Headers(options.headers)),body:options.body??null});
    return new Promise((resolve,reject)=>{
      const child=spawn(process.platform==='win32'?'python':'python3',['-c',worker],{stdio:['pipe','pipe','pipe'],windowsHide:true,env:environment});
      let settled=false,size=0,errorKind='';const chunks=[];
      const finish=(error,value)=>{if(settled)return;settled=true;options.signal?.removeEventListener('abort',abort);error?reject(error):resolve(value)};
      const abort=()=>{child.kill();finish(options.signal.reason||new DOMException('Aborted','AbortError'))};
      options.signal?.addEventListener('abort',abort,{once:true});
      child.on('error',()=>finish(failure('NATIVE_START_FAILED')));
      child.stdout.on('data',chunk=>{size+=chunk.length;if(size>maxResponseBytes){child.kill();finish(failure('NATIVE_RESPONSE_TOO_LARGE'))}else chunks.push(chunk)});
      child.stderr.on('data',chunk=>{if(errorKind.length<100)errorKind+=chunk.toString('utf8')});
      child.stdin.on('error',()=>{});
      child.on('close',code=>{
        if(settled)return;
        if(code!==0){finish(failure('NATIVE_'+(/^[A-Z0-9_]{1,80}$/.test(errorKind)?errorKind:'REQUEST_FAILED')));return}
        try{
          const bytes=Buffer.concat(chunks),split=bytes.indexOf(10);
          if(split<0||split>131072)throw failure('NATIVE_INVALID_HEADERS');
          const meta=JSON.parse(bytes.subarray(0,split).toString('utf8'));
          finish(null,new Response([204,205,304].includes(meta.status)?null:bytes.subarray(split+1),{status:meta.status,headers:meta.headers}));
        }catch{finish(failure('NATIVE_INVALID_RESPONSE'))}
      });
      child.stdin.end(input);if(options.signal?.aborted)abort();
    });
  };
}
export const nativeFetch=createNativeFetch();
