# Windows SAPI text-to-speech: writes 48 kHz 16-bit mono wavs directly (no resample afterwards), or lists the installed
# voices with -List.
#   -TextFile <txt> -Wav <wav> [-Words <json>] [-Voice <name>] [-Rate n]   one narration
#   -Jobs <file.json>   several in one process: [{ "text": "<txt file>", "wav", "words", "voice", "rate" }], one
#                       synthesizer for all (tts.mjs speakMany), so PowerShell and System.Speech load once per run
# -Words / "words": also writes when each word starts, as JSON { end, marks: [{ t, c, n }] } (seconds, character
# position and length; AftWordMarks below says how to read them).
param([string]$TextFile, [string]$Wav, [string]$Voice, [int]$Rate = 0, [string]$Words, [string]$Jobs, [switch]$List)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$tts = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
    if ($List) { $tts.GetInstalledVoices() | ForEach-Object { $_.VoiceInfo.Name }; return }
    $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(48000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
    # The word events are collected in C#: a PowerShell handler or event queue fails (exit 2, no message) on SAPI's
    # thread once a narration is longer than a few words.
    Add-Type -ReferencedAssemblies System.Speech -TypeDefinition @'
using System.Collections.Generic;
using System.Globalization;
using System.Speech.Synthesis;
public class AftWordMarks {
    // AudioPosition runs fast by a factor that depends on the voice, so a bookmark marks the end of the text: tts.mjs
    // scales every time by the wav's real length over "end". The text goes in through a PromptBuilder (for the
    // bookmark), which offsets CharacterPosition by its SSML header; tts.mjs takes that offset from the first word.
    // The handlers are attached once, when the synthesizer is wrapped; each Speak starts a fresh list, so marks never
    // carry over from one narration to the next.
    readonly SpeechSynthesizer tts;
    readonly List<string> marks = new List<string>();
    double end = -1;
    public AftWordMarks(SpeechSynthesizer tts) {
        this.tts = tts;
        tts.SpeakProgress += (s, e) => { lock (marks) marks.Add(string.Format(CultureInfo.InvariantCulture, "{{\"t\":{0:0.###},\"c\":{1},\"n\":{2}}}",
            e.AudioPosition.TotalSeconds, e.CharacterPosition, e.CharacterCount)); };
        tts.BookmarkReached += (s, e) => { end = e.AudioPosition.TotalSeconds; };
    }
    public string Speak(string text) {
        lock (marks) marks.Clear();
        end = -1;
        var prompt = new PromptBuilder();
        prompt.AppendText(text);
        prompt.AppendBookmark("end");
        tts.Speak(prompt);
        lock (marks) return string.Format(CultureInfo.InvariantCulture, "{{\"end\":{0:0.###},\"marks\":[{1}]}}", end, string.Join(",", marks));
    }
}
'@
    $marks = New-Object AftWordMarks($tts)
    $defaultVoice = $tts.Voice.Name
    function Invoke-AftJob([string]$text, [string]$wav, [string]$words, [string]$voice, [int]$rate) {
        if ($voice) { $tts.SelectVoice($voice) } else { $tts.SelectVoice($defaultVoice) }
        $tts.Rate = $rate
        $tts.SetOutputToWaveFile($wav, $format)
        try {
            $said = [IO.File]::ReadAllText($text)
            if ($words) { [IO.File]::WriteAllText($words, $marks.Speak($said)) } else { $tts.Speak($said) }
        }
        finally { $tts.SetOutputToNull() }   # closes the wav, so it is complete before the next one starts
    }
    if ($Jobs) {
        $todo = [IO.File]::ReadAllText($Jobs) | ConvertFrom-Json
        foreach ($job in $todo) {
            $r = 0; if ($null -ne $job.rate) { $r = [int]$job.rate }
            Invoke-AftJob $job.text $job.wav $job.words $job.voice $r
        }
        return
    }
    Invoke-AftJob $TextFile $Wav $Words $Voice $Rate
}
finally { $tts.Dispose() }
