-- Mesen 2, Dendy. Select the local game below or use noise_pairs.py.
-- Only aggregated counts are printed. No sound, samples or ordered events.
local game = "bucky"
local startPB = {[360]=true,[550]=true,[700]=true,[870]=true,[1050]=true}
local function buttons(n)
    if game=="pb2" then return {start=startPB[n] or false} end
    if game=="tmnt" then
        for _,k in ipairs({700,780,850,930,1040,1130,1230}) do
            if n>=k and n<k+4 then return {start=true} end
        end
        return {}
    end
    if n>=2290 then return {right=true,a=n%38<22,b=n%8<3} end
    if n>=345 then
        local period=n>=2000 and 100 or 19
        return {start=n%period<4,a=n%8<3,b=n%13<3}
    end
    return {start=n>=80 and n<=343 and n%80<4}
end

local bounds=({bucky={2290,3080},tmnt={1600,2300},pb2={1200,2099}})[game]
local frame, groups=0, {}
local function amplitude(s,name)
    local p="apu."..name..".envelope."
    if s[p.."lengthCounter.counter"]==0 then return 0 end
    if s[p.."constantVolume"] then return s[p.."volume"] end
    return s[p.."counter"]
end

local function observe(s)
    local v=amplitude(s,"noise")
    if v==0 or not s["apu.dmc.silenceFlag"] or not s["apu.dmc.bufferEmpty"]
        or s["apu.dmc.bytesRemaining"]~=0 then return end
    local running=s["apu.triangle.linearCounter"]>0 and s["apu.triangle.lengthCounter.counter"]>0
    local p,q=amplitude(s,"square1"),amplitude(s,"square2")
    local mask=(p>0 and 1 or 0)+(q>0 and 2 or 0)
    local group=table.concat({game,s["apu.noise.timer.period"],s["apu.noise.modeFlag"] and 1 or 0,
        v,s["apu.noise.envelope.constantVolume"] and 1 or 0,s["apu.triangle.timer.lastOutput"],
        running and 1 or 0,mask},",")
    local code=s["apu.dmc.outputLevel"]
    local pulses=table.concat({p,q,s["apu.square1.duty"],s["apu.square2.duty"]},",")
    local g=groups[group] or {}
    groups[group]=g
    local h=g[code] or {}
    g[code]=h
    h[pulses]=(h[pulses] or 0)+1
end

local function total(h)
    local count=0
    for _,v in pairs(h) do count=count+v end
    return count
end

emu.addEventCallback(function() emu.setInput(buttons(frame),0) end,emu.eventType.inputPolled)
emu.addEventCallback(function()
    frame=frame+1
    if frame<bounds[1] then return end
    local s=emu.getState()
    observe(s)
    if frame==bounds[2] then
        for name,g in pairs(groups) do
            for d0,a in pairs(g) do
                for d1,b in pairs(g) do
                    if d1>d0 then
                        local same=0
                        for k,n in pairs(a) do same=same+math.min(n,b[k] or 0) end
                        print("PAIR "..table.concat({name,d0,d1,total(a),total(b),same},","))
                    end
                end
            end
        end
        print("END "..s.region.." "..game)
        emu.stop(0)
    end
end,emu.eventType.endFrame)
