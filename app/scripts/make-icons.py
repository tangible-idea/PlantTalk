import sys
from PIL import Image, ImageDraw
out = sys.argv[1]
def cubic(p0,p1,p2,p3,n=60):
    return [tuple((1-t)**3*p0[i]+3*(1-t)**2*t*p1[i]+3*(1-t)*t**2*p2[i]+t**3*p3[i] for i in range(2)) for t in [k/n for k in range(n+1)]]
# 웹 로고 SVG(viewBox 26): M5 21 c0-9 5-15 16-16 -.5 10 -6 16 -15 16 / 잎맥 M5 21 c3-5 6-8 10-10
leaf = cubic((5,21),(5,12),(10,6),(21,5)) + cubic((21,5),(20.5,15),(15,21),(6,21))[1:]
vein = cubic((5,21),(8,16),(11,13),(15,11))
def draw(size, bg, leaf_px, transparent=False, fill=(66,107,49)):
    S=4; W=size*S
    im = Image.new("RGBA",(W,W),(0,0,0,0) if transparent else bg)
    d = ImageDraw.Draw(im)
    scale = leaf_px*S/18.0; ox = W/2-13*scale; oy = W/2-13*scale
    P = lambda pts: [(ox+x*scale, oy+y*scale) for x,y in pts]
    d.polygon(P(leaf), fill=fill+(255,))
    lw = max(2,int(1.6*scale))
    light = (202,250,104,255)
    r=lw/2
    pts=P(cubic((5,21),(8,16),(11,13),(15,11),n=600))
    for x,y in pts: d.ellipse((x-r,y-r,x+r,y+r),fill=light)
    return im.resize((size,size),Image.LANCZOS)
lime=(202,250,104,255); bg=(244,246,243,255)
draw(1024, lime, 560).convert("RGB").save(f"{out}/icon-only.png")
draw(1024, lime, 430, transparent=True).save(f"{out}/icon-foreground.png")
Image.new("RGB",(1024,1024),lime[:3]).save(f"{out}/icon-background.png")
sp = Image.new("RGB",(2732,2732),bg[:3]); sp.paste(draw(600,bg,330), (1066,1066)); sp.save(f"{out}/splash.png")
sp.save(f"{out}/splash-dark.png")
