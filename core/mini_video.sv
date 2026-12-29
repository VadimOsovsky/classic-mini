// The game keeps running while hidden. Keep DE and all sync signals intact,
// and leave the system OSD usable. No connection to pause or audio.
module mini_black (
    input wire clk, vs, hide,
    input wire [23:0] rgb,
    output wire [23:0] picture
);
    reg prev_vs = 0, hidden = 0;
    always @(posedge clk) begin
        prev_vs <= vs;
        if (vs && !prev_vs) hidden <= hide;
    end
    assign picture = hidden ? 24'd0 : rgb;
endmodule

// Native analog branch only, before RGB/YPbPr and Y/C encoding. CLK_VIDEO
// is 8 clocks per NES dot, including the RF and composite filter modes.
// The scandoubler halves line time, so one original dot then takes 4 clocks.
module mini_position (
    input wire clk, doubled,
    input wire [6:0] setting,
    input wire hs, vs, cs, de,
    input wire [23:0] rgb,
    output wire hs_out, vs_out, cs_out, de_out,
    output wire [23:0] rgb_out
);
    // OSD order 0, +1 ... +32, -32 ... -1 keeps old CFGs centered.
    // Latch in vertical blanking so a change cannot split a picture.
    reg prev_vs = 0;
    reg [9:0] delay_clocks = 10'd264;
    wire [6:0] wrapped = setting > 7'd64 ? 7'd0 : setting;
    wire [6:0] biased = wrapped > 7'd32 ? wrapped - 7'd33 : wrapped + 7'd32;
    always @(posedge clk) begin
        prev_vs <= vs;
        if (vs && !prev_vs)
            delay_clocks <= doubled ? 10'd136 + {1'b0,biased,2'b00}
                                    : 10'd8 + {biased,3'b000};
    end

    // Reference delay = 33 dots. Both extremes therefore use past data
    // (8..520 clocks), with no frame buffer and no variable sync phase.
    reg [9:0] wr = 0;
    reg [24:0] pixels [0:1023];
    reg [24:0] sample;
    reg [263:0] hpipe = 0, vpipe = 0, cpipe = 0;
    always @(posedge clk) begin
        wr <= wr + 1'd1;
        pixels[wr] <= {de,rgb};
        sample <= pixels[wr - delay_clocks + 10'd1];
        hpipe <= {hpipe[262:0],hs};
        vpipe <= {vpipe[262:0],vs};
        cpipe <= {cpipe[262:0],cs};
    end
    assign hs_out = hpipe[263];
    assign vs_out = vpipe[263];
    assign cs_out = cpipe[263];

    // A large shift can otherwise put active luma in the sync or burst
    // interval. Protect six dots before HS and 22 after its trailing edge.
    reg [7:0] porch = 0;
    always @(posedge clk) begin
        if (hs_out) porch <= doubled ? 8'd88 : 8'd176;
        else if (porch != 0) porch <= porch - 1'd1;
    end
    wire near_sync = hs_out || (doubled ? hpipe[239] : hpipe[215]) || porch != 0;
    wire clip = delay_clocks != 10'd264 && near_sync;
    assign de_out = sample[24] && !clip;
    assign rgb_out = clip ? 24'd0 : sample[23:0];
endmodule
