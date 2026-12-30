// Check the pre-palette pause buffer and both PAL signal chains
// together. A 312-line raster contains an integral number of carrier cycles.
// The same dots must therefore produce exactly the same decoded frame.
module mini_pal_tb;
    reg clk=0, clk85=0, clk_video=0, reset=1, dot_ce=0;
    reg [8:0] cycle=0, scanline=0;
    reg hold_frame=0, premium=0;
    reg junior=0;
    reg [8:0] live_dot=0;
    wire [8:0] held_dot;
    wire [8:0] dot = hold_frame ? held_dot : live_dot;
    mini_frame buffer (
        .clk(clk), .hold_frame(hold_frame), .capture(dot_ce),
        .x(cycle), .y(scanline), .dot_in(live_dot), .dot_out(held_dot)
    );

    wire pix,hs,vs,hb,vb,crop_h,crop_v;
    wire [7:0] r,g,b;
    pal_av av (
        .clk(clk), .clk85(clk85), .clk_video(clk_video), .reset(reset),
        .junior(junior), .reload_count(5'd0),
        .dot_ce(dot_ce), .cycle(cycle), .scanline(scanline),
        .color(dot[5:0]), .emphasis(dot[8:6]), .premium(premium),
        .hue(8'd0), .sat(8'd128), .contrast(16'd2857),
        .brightness(16'sd0), .sharp(2'd0),
        .pix(pix), .hs(hs), .vs(vs), .hb(hb), .vb(vb), .r(r), .g(g), .b(b)
    );
    composite_crop crop(clk_video,pix,hb,vb,2'd1,crop_h,crop_v);

    localparam PIXELS = 512 * 240;
    reg [23:0] reference [0:PIXELS-1];
    integer n=0, count=0, changed=0;
    always @(posedge clk_video) if (pix && !crop_h && !crop_v) begin
        if (count >= PIXELS || ^{r,g,b} === 1'bx)
            $fatal(1,"Invalid active sample %0d",count);
        if (hold_frame) begin
            if ({r,g,b} !== reference[count])
                $fatal(1,"PAL replay at (%0d,%0d): %h expected %h",
                       count%512,count/512,{r,g,b},reference[count]);
        end else begin
            reference[count] = {r,g,b};
            if (count && reference[count] != reference[count-1]) changed++;
        end
        count++;
    end
    task tick;
        #1 clk85=1; clk_video=(n%2)==0; clk=(n%4)<2;
        #1 clk85=0; n++;
    endtask
    task row(input integer y);
        scanline = y == 311 ? 511 : y;
        premium = junior || (y >= 120 && y < 240);
        for (integer x=0; x<341; x++) begin
            cycle=x;
            // Change all nine source bits while paused, including emphasis.
            live_dot = ((y*73 + x*19 + (x>>3)) & 511) ^ {9{hold_frame}};
            dot_ce=0; repeat(12) tick;
            dot_ce=1; repeat(4) tick;
        end
    endtask
    initial begin
        junior=$test$plusargs("junior");
        repeat(32) tick;
        reset=0;
        for (integer frame=0; frame<2; frame++) begin
            hold_frame=frame[0];
            count=0;
            for (integer y=264; y<312; y++) row(y);
            for (integer y=0; y<264; y++) row(y);
            if (count != PIXELS || changed < PIXELS/2)
                $fatal(1,"Expected a full non-uniform PAL frame, got %0d samples, %0d changes",count,changed);
        end
        $display("PASS: %0d identical samples on Mini pause, Dendy Junior=%b",count,junior);
        $finish;
    end
endmodule
