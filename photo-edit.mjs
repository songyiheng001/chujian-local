import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {inspectImageDataUrl} from './image-validation.mjs';

export const REPAIR_TARGETS=Object.freeze({features:'五官与表情',integration:'比例、边缘与接触',lighting:'光线与肤色',texture:'皮肤与摄影质感'});
export function editRegion(value){
  if(value==null)return null;
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['x','y','width','height'].includes(k)))throw invalid();
  const {x,y,width,height}=value;
  if(![x,y,width,height].every(Number.isFinite)||x<0||y<0||width<.02||height<.02||x+width>1.000001||y+height>1.000001||width*height>.8)throw invalid();
  return {x,y,width,height};
}
function invalid(){return Object.assign(new Error('请框选有效修改区域，范围应小于整张照片的 80%。'),{status:400,code:'invalid_edit_region'})}
export async function composePhotoRegion(source,candidate,region,{python=process.env.CHUJIAN_PYTHON||(process.platform==='win32'?'python':'python3')}={}){
  region=editRegion(region);if(!region)return candidate;
  const a=inspectImageDataUrl(source,{reference:true}),b=inspectImageDataUrl(candidate,{reference:true});
  if(a.width!==b.width||a.height!==b.height)throw Object.assign(new Error('修改结果尺寸与原图不一致，未进行区域合成。'),{status:502,code:'region_size_mismatch'});
  return runPhotoRaster({source,candidate,region},python);
}
export async function weakenBaseFace(source,region){
  inspectImageDataUrl(source,{reference:true});region=editRegion(region);if(!region)throw invalid();
  return runPhotoRaster({source,region,mode:'weaken'},process.env.CHUJIAN_PYTHON||(process.platform==='win32'?'python':'python3'));
}
async function runPhotoRaster(payload,python){
  const image=await new Promise((resolve,reject)=>{
    const child=spawn(python,[fileURLToPath(new URL('./photo-raster.py',import.meta.url))],{windowsHide:true,stdio:['pipe','pipe','pipe']});
    const chunks=[];let size=0;const timer=setTimeout(()=>child.kill(),30000);
    child.on('error',()=>{clearTimeout(timer);reject(Object.assign(new Error('局部处理环境不可用，请安装 Pillow 后重试。'),{status:503,code:'photo_raster_unavailable'}))});
    child.stdout.on('data',v=>{size+=v.length;if(size>24*1024*1024)child.kill();else chunks.push(v)});
    child.stderr.resume();child.stdin.on('error',()=>{});
    child.on('close',code=>{clearTimeout(timer);if(code!==0)reject(Object.assign(new Error('局部合成未完成，原照片仍保留。'),{status:503,code:'photo_raster_failed'}));else resolve(Buffer.concat(chunks).toString('utf8'))});
    child.stdin.end(JSON.stringify(payload));
  });
  inspectImageDataUrl(image,{reference:true});return image;
}
