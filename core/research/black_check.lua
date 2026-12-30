-- Back to the Future (U), NES Dendy, Mesen --testRunner --enableStdout --nes.region=Dendy
-- ROM SHA256 046AF920590C2361D465BD0E86F04BBA5B2F25FD7D89BEA2E7F331D1117FD98F
local n,mask,reference,prev = 0,nil,nil,nil
local function read(a) return emu.read(a,emu.memType.nesPpuMemory) end
local function palette(i) return emu.read(i,emu.memType.nesPaletteRam) & 63 end
-- PPUMASK $0E: background only. Addressing below assumes the checked
-- pattern table, unscrolled NT0 and no pixels from sprites.
local function slot(x,y)
 local tile=read(0x2000+(y//8)*32+x//8)
 local attr=read(0x23c0+(y//32)*8+x//32)
 local bank=(attr >> (((y//16)%2)*4 + ((x//16)%2)*2)) & 3
 local base=tile*16+y%8
 local bit=7-x%8
 local index=((read(base)>>bit)&1) + 2*((read(base+8)>>bit)&1)
 return index==0 and 0 or bank*4+index
end
emu.addMemoryCallback(function(a,v) mask=v end,emu.callbackType.write,0x2001)
emu.addEventCallback(function()
 emu.setInput({start=n>=100 and n<=602 and n%100<3},0)
end,emu.eventType.inputPolled)
emu.addEventCallback(function()
 n=n+1
 if n<610 then return end
 local s=emu.getState()
 assert(mask==0x0e and s['ppu.tmpVideoRamAddr']==0 and s['ppu.xScroll']==0)
 assert(s['ppu.control.backgroundPatternAddr']==0)
 local data={}
 for i=0,0x2fff do data[i+1]=string.char(read(i)) end
 local vram=table.concat(data)
 reference=reference or vram
 assert(vram==reference,'CHR/NT change at '..n)
 for x=121,129 do assert(slot(x,200)==9) end
 for x=136,145 do assert(slot(x,200)==0) end
 for x=99,101 do
  for y=192,194 do assert(slot(x,y)==9) end
 end
 local fg,bg=palette(9),palette(0)
 assert(bg==0x0f and fg==(n<618 and 0x2d or n<626 and 0x1d or 0x0d))
 if fg~=prev or n==633 then
  print(string.format('frame=%d $3F09=$%02X $3F00=$%02X PPUMASK=$%02X CHR_NT=stable',n,fg,bg,mask))
 end
 prev=fg
 if n==633 then emu.stop(0) end
end,emu.eventType.endFrame)
