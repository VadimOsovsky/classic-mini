-- Mesen 2, Power Blade 2 (U), NES-TLROM, PRG+CHR CRC D273B409.
-- No stored waveform or event log. Only joint counts at end of frame.
local frame = 0
local function group()
    return {mask={}, pulse={}, noise={}, n=0}
end
local scenes = {title=group(), select=group(), stage=group()}
local function count(t,key) t[key]=(t[key] or 0)+1 end
local function amp(s,name)
    local prefix="apu."..name..".envelope."
    if s[prefix.."lengthCounter.counter"]==0 then return 0 end
    if s[prefix.."constantVolume"] then return s[prefix.."volume"] end
    return s[prefix.."counter"]
end

emu.addEventCallback(function()
    if frame==360 or frame==550 or frame==700 or frame==870 or frame==1050 then
        emu.setInput({start=true},0)
    end
end,emu.eventType.inputPolled)

emu.addEventCallback(function()
    frame=frame+1
    if frame==20 then print("PB region "..emu.getState().region) end
    local g=nil
    if frame>=100 and frame<350 then g=scenes.title end
    if frame>=850 and frame<1050 then g=scenes.select end
    if frame>=1200 and frame<2100 then g=scenes.stage end
    if g~=nil then
        local s=emu.getState()
        local mask=0
        local a={0,0}
        for i=1,2 do
            local c="square"..i
            local v=amp(s,c)
            if v>0 and s["apu."..c..".realPeriod"]>=8 then
                a[i]=16*s["apu."..c..".duty"]+v
                mask=mask+2^(i-1)
            end
        end
        if s["apu.triangle.lengthCounter.counter"]>0 and s["apu.triangle.linearCounter"]>0 then
            mask=mask+4
        end
        local silent=s["apu.dmc.silenceFlag"]
        if not silent then mask=mask+16 end
        local n=amp(s,"noise")
        if n>0 then
            mask=mask+8
            -- high bit for held DMC, then seven DAC bits and four noise bits
            count(g.noise,(silent and 2048 or 0)+16*s["apu.dmc.outputLevel"]+n)
        end
        count(g.pulse,64*a[1]+a[2])
        count(g.mask,math.floor(mask))
    end
    if frame==2100 then
        for _,name in ipairs({"title","select","stage"}) do
            for _,kind in ipairs({"mask","pulse","noise"}) do
                local hist=scenes[name][kind]
                for key=0,4095 do
                    if hist[key] then print("PB "..name.." "..kind.." "..key.." "..hist[key]) end
                end
            end
        end
        emu.stop(0)
    end
end,emu.eventType.endFrame)
