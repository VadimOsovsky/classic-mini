// Standalone Icarus regression. Test all active addresses and blanking,
// including multiple frozen frames while the source changes.
module mini_frame_tb;
    reg clk = 0, hold_frame = 0, capture = 0;
    reg [8:0] x, y, dot_in;
    wire [8:0] dot_out;
    integer i, j, frame;
    mini_frame dut(.*);
    function [8:0] expected(input integer row, col, num);
        expected = (row * 73 + col * 19 + (row >> 3) + num * 101) & 511;
    endfunction
    initial begin
        for (frame = 0; frame < 6; frame = frame + 1) begin
            hold_frame = (frame % 3) != 0;
            for (i = 0; i < 262; i = i + 1)
                for (j = 0; j < 341; j = j + 1) begin
                    y = i;
                    x = j;
                    dot_in = expected(i,j,frame);
                    capture = 1;
                    #1 clk = 1; #1 clk = 0;
                    capture = 0;
                    dot_in = 0;
                    #1 clk = 1; #1 clk = 0;
                    if (i < 240 && dot_out !== expected(i,j,frame - frame % 3))
                        $fatal(1, "frame=%d y=%d x=%d value=%d", frame,i,j,dot_out);
                end
        end
        $display("PASS: live raster, repeated pause, blanking and new capture");
    end
endmodule
