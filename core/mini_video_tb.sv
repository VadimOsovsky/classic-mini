`timescale 1ns/1ps
module mini_video_tb;
    reg clk = 0, hs = 0, vs = 0, cs = 0, de = 0, hide = 0, doubled = 0;
    reg [6:0] setting = 0;
    reg [23:0] rgb = 0;
    wire [23:0] picture, rgb_out;
    wire hs_out, vs_out, cs_out, de_out;
    mini_black blank (.*);
    mini_position analog (.rgb(picture), .*);

    // A distinct value every clock also catches sub-dot errors in the
    // decoder modes, where several different samples belong to one dot.
    function automatic [23:0] color(input integer x, input integer step);
        color = (x >= 0 && x < 256*step) ? 24'hA00001 + x : 0;
    endfunction

    integer idx, mode, step, x, t, source, shift, hits, line;
    reg expected_hs, expected_vs, protected_time;
    reg [23:0] expected_rgb;
    initial begin
        for (mode = 0; mode < 2; mode = mode + 1) begin
            doubled = mode[0];
            step = doubled ? 4 : 8;
            line = 341*step;

            // Start the zero-position test with the RGB correction latched.
            // Returning to zero must take effect on the first frame after VS.
            setting = 7'd8;
            vs = 1;
            #1 clk = 1; #1 clk = 0;
            vs = 0;
            #1 clk = 1; #1 clk = 0;
            if (analog.delay_clocks !== 264 + 8*step) $fatal(1,"RGB correction missing");

            for (idx = 0; idx <= 65; idx = idx + 1) begin
                setting = idx == 65 ? 127 : idx;
                shift = idx == 65 ? 0 : (idx <= 32 ? idx : idx-65);
                hits = 0;
                // One blank line followed by active video and the next HS.
                for (t = -line; t < line + 264; t = t + 1) begin
                    x = (t + line) % line;
                    vs = t < -line/2 && t > -line + 1;
                    hs = x >= 277*step && x < 302*step;
                    cs = hs ^ vs;
                    de = t >= 0 && x < 256*step;
                    rgb = de ? color(x,step) : 0;
                    if (t == 64*step) setting = 7'd12; // wait until next VS
                    #1 clk = 1;
                    #1;
                    if (picture !== rgb) $fatal(1,"Unrequested blackout");
                    if (t >= -line + 264) begin
                        x = (t - 263 + line) % line;
                        expected_hs = x >= 277*step && x < 302*step;
                        expected_vs = t-263 < -line/2 && t-263 > -line + 1;
                        if ({hs_out,vs_out,cs_out} !== {expected_hs,expected_vs,expected_hs ^ expected_vs})
                            $fatal(1,"Sync moved at shift=%0d t=%0d",shift,t);
                    end
                    if (t >= 263 - 32*step && t < line + 263 - 32*step) begin
                        x = t - 263;
                        source = x - shift*step;
                        protected_time = x < -17*step || x >= 271*step;
                        expected_rgb = protected_time ? 0 : color(source,step);
                        if (rgb_out !== expected_rgb || de_out !== (expected_rgb != 0))
                            $fatal(1,"step=%0d shift=%0d x=%0d got %h expected %h",
                                   step, shift, x, rgb_out, expected_rgb);
                        if (rgb_out == color(128*step,step)) hits = hits+1;
                    end
                    clk = 0;
                end
                if (hits != 1) $fatal(1,"Lost or repeated center marker");
            end
        end

        // The game bus changes throughout. The request is honored only
        // on a new VS, without an extra black frame on release.
        rgb = 24'h112233;
        hide = 1;
        #1 clk = 1; #1 clk = 0;
        if (picture !== rgb) $fatal(1,"Mid-frame blackout");
        vs = 1;
        #1 clk = 1; #1 clk = 0;
        if (picture !== 0) $fatal(1,"Blackout missing");
        hide = 0;
        rgb = 24'h445566;
        #1 clk = 1; #1 clk = 0;
        vs = 0;
        repeat (600) begin
            rgb = rgb + 1;
            #1 clk = 1; #1 clk = 0;
            if (picture !== 0) $fatal(1,"Mid-frame release");
        end
        if (rgb_out !== 0) $fatal(1,"Analog blackout missing");
        vs = 1;
        #1 clk = 1; #1 clk = 0;
        if (picture !== rgb) $fatal(1,"Did not restore live pixels");
        $display("PASS: -32..+32, fallback, 8/4 clocks, sync, porches and independent blackout");
        $finish;
    end
endmodule
