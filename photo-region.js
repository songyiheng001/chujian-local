// 框选坐标以原始图片比例保存，缩放预览不改变实际编辑范围。
export async function regionPicker(canvas,url){
  const image=new Image();image.src=url;await image.decode();
  canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
  const ctx=canvas.getContext('2d');let region=null,start=null;
  const position=e=>{const b=canvas.getBoundingClientRect();return {x:Math.max(0,Math.min(1,(e.clientX-b.left)/b.width)),y:Math.max(0,Math.min(1,(e.clientY-b.top)/b.height))}};
  const paint=()=>{ctx.drawImage(image,0,0);if(region){const x=region.x*canvas.width,y=region.y*canvas.height,w=region.width*canvas.width,h=region.height*canvas.height;ctx.fillStyle='rgba(70,111,80,.18)';ctx.fillRect(x,y,w,h);ctx.strokeStyle='#39714b';ctx.lineWidth=Math.max(2,canvas.width/350);ctx.strokeRect(x,y,w,h)}};
  canvas.onpointerdown=e=>{start=position(e);canvas.setPointerCapture(e.pointerId)};
  canvas.onpointermove=e=>{if(!start)return;const p=position(e);region={x:Math.min(start.x,p.x),y:Math.min(start.y,p.y),width:Math.abs(p.x-start.x),height:Math.abs(p.y-start.y)};paint()};
  canvas.onpointerup=()=>{start=null;canvas.dispatchEvent(new Event('change'))};canvas.onpointercancel=()=>{start=null};paint();
  return ()=>region;
}
