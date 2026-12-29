"""只通过标准输入处理图片；框外像素沿用原图，羽化仅发生在框内。"""
import base64
import io
import json
import math
import sys
from PIL import Image, ImageOps, ImageFilter

Image.MAX_IMAGE_PIXELS = 25000000

def decode(value):
    image = Image.open(io.BytesIO(base64.b64decode(value.split(',', 1)[1], validate=True)))
    image.load()
    return ImageOps.exif_transpose(image).convert('RGB')

def compose(source, candidate, region):
    if source.size != candidate.size:
        raise ValueError('size mismatch')
    w, h = source.size
    left, top = math.floor(region['x'] * w), math.floor(region['y'] * h)
    right = min(w, math.ceil((region['x'] + region['width']) * w))
    bottom = min(h, math.ceil((region['y'] + region['height']) * h))
    feather = max(1, round(min(right-left, bottom-top) * .06))
    mask = Image.new('L', (right-left, bottom-top))
    mask.putdata([round(255 * min(1, min(x+.5, y+.5, right-left-x-.5, bottom-top-y-.5) / feather))
                  for y in range(bottom-top) for x in range(right-left)])
    result = source.copy()
    result.paste(candidate.crop((left, top, right, bottom)), (left, top), mask)
    return result

if __name__ == '__main__':
    data = json.load(sys.stdin)
    source = decode(data['source'])
    if data.get('mode') == 'weaken':
        # 弱化底图原脸的高频特征，保留大尺度光影；不改本人参考照。
        radius = max(2, min(source.size[0] * data['region']['width'], source.size[1] * data['region']['height']) * .08)
        candidate = source.filter(ImageFilter.GaussianBlur(radius))
    else:
        candidate = decode(data['candidate'])
    output = compose(source, candidate, data['region'])
    buffer = io.BytesIO()
    output.save(buffer, format='PNG')
    sys.stdout.write('data:image/png;base64,' + base64.b64encode(buffer.getvalue()).decode('ascii'))
