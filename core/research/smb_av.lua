-- Mesen 2, Super Mario Bros. (World), stationary at the start of 1-1.
-- Only aggregated counts. No sample capture or changes to CPU/PPU memory.
local frame, frames = 0, 0
local mask, sky, dmc, noise = {}, {}, {}, {}
local all_dmc, noise_dmc = {}, {}
local reg, duty, pairs_seen = {}, {{0,0,0,0}, {0,0,0,0}}, {}
local function count(t,key) t[key]=(t[key] or 0)+1 end
-- Last direct load is only a cross-check. DMC playback can change the DAC.
local function check_dmc(t,s,dac)
  local written=reg[0x4011]
  local silent=s["apu.dmc.silenceFlag"]
  local empty=s["apu.dmc.bufferEmpty"]
  local done=s["apu.dmc.bytesRemaining"]==0
  count(t,"frames")
  if silent then count(t,"silent") end
  if empty then count(t,"empty") end
  if done then count(t,"done") end
  if silent and empty and done then count(t,"held") end
  if written and written%128==dac then count(t,"match") end
end
local function report_dmc(name,t)
  print(string.format("AV DMC %s frames=%d silenceFlag=%d bufferEmpty=%d bytesRemainingZero=%d held=%d match$4011=%d",
    name,t.frames or 0,t.silent or 0,t.empty or 0,t.done or 0,t.held or 0,t.match or 0))
end
local function summary(t)
  local items={}
  for k,v in pairs(t) do items[#items+1]=string.format("$%02X=%d",k,v) end
  table.sort(items)
  return table.concat(items," ")
end
local function cpu(a) return emu.read(a,emu.memType.nesMemory) end

emu.addMemoryCallback(function(a,v)
  if frames>0 then count(mask,v) end
end,emu.callbackType.write,0x2001,0x2001)
emu.addMemoryCallback(function(a,v) reg[a]=v end,emu.callbackType.write,0x4000,0x4015)
emu.addEventCallback(function()
  if frame==150 then emu.setInput({start=true},0) end
end,emu.eventType.inputPolled)

local function envelope(s,name)
  local e="apu."..name..".envelope."
  if s[e.."lengthCounter.counter"]==0 then return 0 end
  if s[e.."constantVolume"] then return s[e.."volume"] end
  return s[e.."counter"]
end

emu.addEventCallback(function()
  frame=frame+1
  if frame>1600 then emu.stop(1) return end
  if frame<151 or cpu(0x770)~=1 or cpu(0x772)~=3 then return end
  frames=frames+1
  local s=emu.getState()
  local dac=s["apu.dmc.outputLevel"]
  check_dmc(all_dmc,s,dac)
  count(dmc,dac)
  count(sky,emu.read(0,emu.memType.nesPaletteRam))
  local a={0,0}
  for i=1,2 do
    local name="square"..i
    local v=envelope(s,name)
    if s["apu."..name..".realPeriod"]>=8 and v>0 then
      local mode=math.floor(reg[0x4000+4*(i-1)]/64)
      duty[i][mode+1]=duty[i][mode+1]+1
      a[i]=mode*16+v
    end
  end
  -- Joint distribution only. Pattern and pitch are immaterial to this estimate.
  count(pairs_seen,64*a[1]+a[2])
  local n=envelope(s,"noise")
  if n>0 then
    check_dmc(noise_dmc,s,dac)
    local mode=s["apu.noise.envelope.constantVolume"] and 1 or 0
    count(noise,32*dac+16*mode+n)
  end
  if frames==900 then
    print("AV region "..s.region.." end "..frame.." frames "..frames)
    print("AV mask "..summary(mask))
    print("AV backdrop "..summary(sky))
    print("AV DMC holds $30 for "..(dmc[0x30] or 0).." frames")
    report_dmc("all",all_dmc)
    report_dmc("noise",noise_dmc)
    print("AV pulse duties "..table.concat(duty[1],",").." / "..table.concat(duty[2],","))
    for key,v in pairs(pairs_seen) do print("AV pulse "..key.." "..v) end
    for key,v in pairs(noise) do print("AV noise "..key.." "..v) end
    emu.stop(0)
  end
end,emu.eventType.endFrame)
