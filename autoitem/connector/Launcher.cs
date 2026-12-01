using System;
using System.Diagnostics;
using System.IO;
using System.Threading;

internal static class Launcher
{
    private static void Pump(Stream source, Stream destination)
    {
        var buffer = new byte[65536];
        int size;
        while ((size = source.Read(buffer, 0, buffer.Length)) != 0)
        {
            destination.Write(buffer, 0, size);
            destination.Flush();
        }
    }

    private static int Main()
    {
        var folder = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar);
        var python = File.ReadAllText(Path.Combine(folder, "python-path.txt")).Trim();
        var start = new ProcessStartInfo
        {
            FileName = python,
            Arguments = "-X utf8 -u \"" + Path.Combine(folder, "bridge.py") +
                "\" --data-dir \"" + folder + "\"",
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true
        };
        using (var process = Process.Start(start))
        {
            var input = new Thread(() =>
            {
                var destination = process.StandardInput.BaseStream;
                try { Pump(Console.OpenStandardInput(), destination); }
                catch (IOException) { }
                finally { destination.Close(); }
            }) { IsBackground = true };
            input.Start();
            try { Pump(process.StandardOutput.BaseStream, Console.OpenStandardOutput()); }
            catch (IOException) { }
            process.WaitForExit();
            return process.ExitCode;
        }
    }
}
