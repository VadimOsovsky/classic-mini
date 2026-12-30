// The NES pause sequencer runs a second set of PPU counters while the CPU,
// PPU and mapper are stopped in vblank. Store 9 bits per dot, before palette
// expansion or composite modulation. Replay follows those same timing counters.
module mini_frame(
    input wire       clk, hold_frame, capture,
    input wire [8:0] x, y,
    input wire [8:0] dot_in,
    output reg [8:0] dot_out
);
    (* ramstyle = "M10K" *) reg [8:0] dots [0:81839];
    wire active = y < 9'd240 && x < 9'd341;
    // Reserve DSP blocks for the PAL analogue signal path.
    (* multstyle = "logic" *) wire [16:0] row;
    assign row = y * 17'd341;
    wire [16:0] addr = active ? (row + x) : 17'd0;
    always @(posedge clk) begin
        if (!hold_frame && capture && active) dots[addr] <= dot_in;
        dot_out <= dots[addr];
    end
endmodule
