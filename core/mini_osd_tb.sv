// Run against sys/osd.v in the prepared Classic Mini tree.
module mini_osd_tb;
    reg clk = 0, select_osd = 0, strobe = 0;
    reg [15:0] data = 0;
    wire osd_status;
    osd dut(
        .clk_sys(clk), .clk_video(clk), .io_osd(select_osd),
        .io_strobe(strobe), .io_din(data),
        .din(24'h0), .de_in(1'b0), .vs_in(1'b0), .hs_in(1'b0),
        .osd_status(osd_status)
    );
    always #5 clk = ~clk;

    task automatic command(input [3:0] flags);
        reg expected;
        begin
            @(negedge clk);
            data = {12'h004, flags};
            select_osd = 1;
            strobe = 1;
            @(negedge clk);
            strobe = 0;
            @(negedge clk);
            select_osd = 0;
            @(negedge clk);
            expected = flags[0] && !flags[2] && !flags[3];
            if (dut.osd_enable !== expected || osd_status !== expected)
                $fatal(1, "OSD flags %h: enable=%b status=%b", flags, dut.osd_enable, osd_status);
        end
    endtask

    initial begin
        repeat (3) @(negedge clk);
        for (int i = 0; i < 16; i++) begin
            command(4'h1); // open normal OSD before each request
            command(i[3:0]);
            command(4'h0);
            command(i[3:0]);
        end
        $display("PASS normal OSD, INFO and MSG flags from both states");
        $finish;
    end
endmodule
