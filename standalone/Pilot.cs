using System;
using System.IO;
using System.Text;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Interop;
using System.Windows.Input;
using System.Windows.Threading;
using System.Runtime.InteropServices;
using System.Windows.Media.Imaging;
using Msg = System.Collections.Generic.Dictionary<string,object>;

sealed class Pilot {
    readonly Window main = Resources.View("Main.xaml"), bar = Resources.View("Monitor.xaml");
    readonly PilotRuntime runtime = new PilotRuntime();
    readonly PilotSpeech speech;
    readonly Action<object> sendVoice;
    readonly DispatcherTimer homeIdle = new DispatcherTimer { Interval=TimeSpan.FromSeconds(90) };
    readonly DispatcherTimer speechTimeout = new DispatcherTimer { Interval=TimeSpan.FromSeconds(25) };
    long speechSequence, speechSerial;
    string speechRun;
    bool finalSent, pauseReady, retrySpeech;
    // Record text boundaries, never a second copy of a user's dictation.
    readonly System.Collections.Generic.Stack<int> dictatedStarts = new System.Collections.Generic.Stack<int>();
    bool changingGoal;
    string priorRevisionMode;
    int lastPhrase=-1;
    readonly Msg[] presets = new System.Web.Script.Serialization.JavaScriptSerializer().Deserialize<Msg[]>(Resources.Read("presets"));
    readonly System.Collections.Generic.Dictionary<string,int> catalog = new System.Collections.Generic.Dictionary<string,int>();
    const string TestHint = "测试只发送随机色块，不读取屏幕。服务商可能计费。";
    readonly string[] descriptions = { "只标注目标。你完成操作后点「我已操作」继续复查。", "根据当前屏幕给出下一步建议，不执行键鼠操作。", "通过 Windows 辅助功能操作控件，部分应用不支持。按键仍可能发往前台。", "会移动鼠标并输入文字。开始前请关闭敏感窗口，操作时请留意确认提示。" };
    readonly string[] modes = { "引导模式", "单步预览", "后台操作", "直接控制" };
    Profile profile;
    readonly System.Collections.Generic.Dictionary<string,int> scores=new System.Collections.Generic.Dictionary<string,int>();
    string best;
    void ShowScores(bool clear=false) {
        if(clear)scores.Clear();
        best=null;
        int min=Int32.MaxValue;
        var lines=new System.Collections.Generic.List<string>();
        foreach(var row in scores) {
            if(row.Value<min) {min=row.Value;best=row.Key;}
            lines.Add(row.Key+" · "+row.Value+" ms");
        }
        Label("Bench").Text=best==null?"":"单次测试最快 · "+best+"\n"+String.Join("    ",lines);
        B("PickFast").Visibility=best==null?Visibility.Collapsed:Visibility.Visible;
    }
    string key = "", questionId;
    bool loading, running, paused, quitting;
    string taskId, memoryId, resultId, lastGoal, submittedGoal;
    bool reviewing;
    void Preview(string text=null) {
        reviewing=!String.IsNullOrEmpty(text);
        Find<ScrollViewer>("ContextPanel").Visibility=reviewing?Visibility.Visible:Visibility.Collapsed;
        Label("ContextPreview").Text=text??"";
        B("ReviewMemory").Content=reviewing?"收起摘要":"查看摘要";
    }
    int intentSequence;
    bool awaitingReply;
    void Conversation(string id, string count, bool reply=false) {
        awaitingReply=reply;
        bool visible=!String.IsNullOrEmpty(id) && !String.IsNullOrEmpty(count) && count!="0";
        Preview();
        resultId=id;
        memoryId=visible?id:null;
        Find<DockPanel>("Conversation").Visibility=String.IsNullOrEmpty(id)?Visibility.Collapsed:Visibility.Visible;
        B("ReviewMemory").Visibility=Find<CheckBox>("Follow").Visibility=visible?Visibility.Visible:Visibility.Collapsed;
        B("Forget").Content=visible?"清除记忆":"清除本次结果";
        Find<CheckBox>("Follow").IsChecked=false;
        Find<CheckBox>("Follow").Content=(reply?"回答上轮问题":"追问上次任务")+"  ·  附带最近 "+count+" 轮摘要";
    }
    void Forget() {
        if(!running) StopVoice();
        if(running || resultId==null)return;
        string id=resultId;
        if(Find<CheckBox>("Follow").IsChecked==true || TBox("Goal").Text.Trim()==submittedGoal) { TBox("Goal").Clear();Find<CheckBox>("Staged").IsChecked=false; }
        submittedGoal=null;
        lastGoal=null;
        Conversation(null,"0");
        Send(new {type="forget",runId=id});
        Label("Result").Text=Label("History").Text=Label("Count").Text="";
    }
    T Find<T>(string name) where T:class { return (main.FindName(name) ?? bar.FindName(name)) as T; }
    Button B(string n) { return Find<Button>(n); }
    TextBox TBox(string n) { return Find<TextBox>(n); }
    TextBlock Label(string n) { return Find<TextBlock>(n); }
    ComboBox Combo(string n) { return Find<ComboBox>(n); }
    PasswordBox Secret { get { return Find<PasswordBox>("ApiKey"); } }
    static string Value(Msg m,string n) { return m.ContainsKey(n) ? Convert.ToString(m[n]) : ""; }
    static bool Flag(Msg m,string n) { return m.ContainsKey(n) && true.Equals(m[n]); }
    static Brush ColorOf(string s) { return (Brush)new BrushConverter().ConvertFromString(s); }
    static string Selected(ComboBox box) { return (string)((ComboBoxItem)box.SelectedItem).Tag; }

    void ClearGoalUndo() {
        dictatedStarts.Clear();
        B("UndoHomeSpeech").Visibility=Visibility.Collapsed;
    }
    void UndoHomeSpeech() {
        if(running || dictatedStarts.Count==0)return;
        StopVoice();
        var goal=TBox("Goal");
        changingGoal=true;
        try {
            int start=dictatedStarts.Pop();
            goal.Select(start,goal.Text.Length-start);
            goal.SelectedText="";
            goal.CaretIndex=start;
        } finally { changingGoal=false; }
        if(dictatedStarts.Count==0)ClearGoalUndo();
        Label("HomeSpeechHint").Text="已撤销最近一句听写，麦克风已关。";
    }
    string RevisionMode {
        get { return Find<CheckBox>("Handoff").IsChecked==true?"handoff":Find<CheckBox>("AppendGoal").IsChecked==true?"append":"replace"; }
        set {
            Find<CheckBox>("Handoff").IsChecked=value=="handoff";
            Find<CheckBox>("AppendGoal").IsChecked=value=="append";
        }
    }
    void RefreshDraft() {
        var input=TBox("Revision");
        bool hasText=!String.IsNullOrWhiteSpace(input.Text);
        bool speechDraft=priorRevisionMode!=null;
        string mode=RevisionMode;
        string label=mode=="append"?"补充要求":mode=="handoff"?"交接说明":"替换目标";
        Label("DraftMode").Text=(speechDraft?"语音草稿 · ":"")+label;
        Label("DraftMode").Foreground=ColorOf(speechDraft?"#87E4CF":"#9FD0FF");
        Label("DraftHint").Text=mode=="handoff"?"说明已完成的操作，最多 360 字。继续时重新授权。":
            !hasText?"留空沿用原目标。已执行的操作不会撤回。":
            mode=="append"?"保留原目标，追加以上要求。已执行的操作不会撤回。":
            "以上文字将替换原目标。已执行的操作不会撤回。";
        System.Windows.Automation.AutomationProperties.SetName(input,label);
        B("UndoSpeech").Content=lastPhrase>=0?"撤销末句":"撤销语音草稿";
        B("UndoSpeech").Visibility=speechDraft?Visibility.Visible:Visibility.Collapsed;
        B("EditPrevious").IsEnabled=paused && !String.IsNullOrEmpty(lastGoal) && input.Text.Length==0;
        if(paused)B("Pause").Content=hasText?"改后继续":"继续";
    }
    void ResetRevision() {
        lastPhrase=-1;
        priorRevisionMode=null;
        RevisionMode="replace";
        // Drop the text editor's native undo history at task boundaries.
        var input=TBox("Revision");
        input.IsUndoEnabled=false;
        input.Clear();
        input.IsUndoEnabled=true;
        RefreshDraft();
    }
    void UndoSpeech() {
        if(!paused || priorRevisionMode==null || questionId!=null)return;
        StopVoice();
        string mode=priorRevisionMode;
        if(lastPhrase>=0) {
            var input=TBox("Revision");
            input.Text=input.Text.Substring(0,lastPhrase);
            priorRevisionMode=mode;
            RefreshDraft();
            return;
        }
        ResetRevision();
        RevisionMode=mode;
        Label("TaskSpeechHint").Text="已撤销语音草稿，任务仍暂停。";
    }
    bool liveDesktop;
    long liveSerial;
    LiveMic liveMic;
    readonly DispatcherTimer livePoll=new DispatcherTimer { Interval=TimeSpan.FromMilliseconds(35) };
    DateTime liveDeadline;
    void CloseLive() {
        long serial=liveSerial;
        if(serial==0)return;
        liveSerial=0;
        liveDesktop=false;
        livePoll.Stop();
        if(liveMic!=null)liveMic.Dispose();
        liveMic=null;
        speech.Interrupt();
        B("Live").Content="云端语音";
        B("Live").Background=ColorOf("#E9EFF9");
        if(runtime.Online)try { runtime.Send(new {type="cloud.stop",serial=serial}); } catch {}
        Label("HomeSpeechHint").Text="云端语音已关闭。";
    }
    void PollLive() {
        if(liveSerial==0)return;
        if((!liveDesktop && (!main.IsActive || running)) || DateTime.UtcNow>=liveDeadline || !runtime.Online || quitting) {
            if(liveDesktop)End("实时共享已结束。");else CloseLive();return;
        }

        if(liveMic==null)return;
        try {
            for(int i=0;i<8;i++) {
                string frame=liveMic.Next();
                if(frame==null)break;
                if(liveDesktop && questionId!=null)continue;
                runtime.Send(new {type="cloud.audio",serial=liveSerial,pcm=frame});
            }
        } catch { if(liveDesktop)End("实时音频已停止。");else CloseLive(); }
    }
    void OpenLive() {
        if(liveSerial!=0){CloseLive();return;}
        if(quitting || running || questionId!=null)return;
        StopVoice();
        if(Find<CheckBox>("LocalOnly").IsChecked==true || (profile!=null && profile.LocalOnly)) {
            Notice("仅本机模式已禁用云端语音。");return;
        }
        var panel=new StackPanel { Margin=new Thickness(20) };
        var dialog=new Window { Owner=main, Title="OpenAI Realtime · 语音模式", Width=440, SizeToContent=SizeToContent.Height,
            WindowStartupLocation=WindowStartupLocation.CenterOwner, Content=panel };
        panel.Children.Add(new TextBlock { TextWrapping=TextWrapping.Wrap,Text="连接后立即向 api.openai.com 发送麦克风音频，听写最长两分钟，可能计费。使用耳机避免回声。回复由本机朗读。默认只追加听写草稿，不共享屏幕或执行任务。\n\n模型 ID 与临时 API Key（不保存）" });
        var model=new TextBox {Text="gpt-realtime-2.1", Margin=new Thickness(0,10,0,6)};
        var key=new PasswordBox {MaxLength=512, Padding=new Thickness(6)};
        panel.Children.Add(model);panel.Children.Add(key);
        var desktop=new CheckBox { Content="本次改为实时桌面控制（后台模式）",Margin=new Thickness(0,12,0,6) };
        panel.Children.Add(desktop);
        var length=new ComboBox {ItemsSource=new string[]{"实时桌面 2 分钟","实时桌面 5 分钟","实时桌面 10 分钟"},SelectedIndex=0,IsEnabled=false};
        desktop.Checked+=delegate{length.IsEnabled=true;};
        desktop.Unchecked+=delegate{length.IsEnabled=false;length.SelectedIndex=0;};
        panel.Children.Add(length);
        panel.Children.Add(new TextBlock {TextWrapping=TextWrapping.Wrap,Text="勾选后向 OpenAI 持续发送麦克风和所选屏幕 "+(Combo("Display").SelectedIndex+1)+" 的画面，切换窗口仍共享，允许后台点击、滚动和输入。仅在专用窗口使用，隐私内容请先关闭。按所选时长共享，最长十分钟，F9 或停止结束共享。"});
        var ok=new Button {Content="同意并开启云端语音", Margin=new Thickness(0,14,0,4), Padding=new Thickness(8)};
        ok.Click+=delegate{dialog.DialogResult=true;};
        panel.Children.Add(ok);
        if(dialog.ShowDialog()!=true || String.IsNullOrWhiteSpace(key.Password) || quitting || running)return;
        int monitor=Combo("Display").SelectedIndex;
        string displayKey=monitor<0?"":Selected(Combo("Display"));
        if(desktop.IsChecked==true){
            var displays=DesktopPilot.Display.All();
            if(monitor<0 || monitor>=displays.Length || displays[monitor].Key!=displayKey){
                ReloadDisplays(displays);Notice("显示器已变化，请重新选择。");return;
            }
            running=true;paused=false;taskId=null;pauseReady=false;
            ResetQuestion();ResetRevision();
            Label("State").Text="正在连接实时桌面…";
            Label("Kind").Text="实时共享 · 后台";
            Label("Turns").Text=Label("Count").Text=Label("History").Text=Label("Plan").Text="";
            B("Stop").IsEnabled=true;
            B("Pause").IsEnabled=false;
            main.Hide();bar.ShowActivated=false;bar.Show();bar.ShowActivated=true;
            hotkey=RegisterHotKey(barHandle,91,0x4000,0x78);
            if(!hotkey){End("F9 注册失败，未启动共享。");return;}
            liveDesktop=true;
        }
        liveSerial=++speechSequence;
        B("Live").Content="停止云端语音";
        B("Live").Background=ColorOf("#FFD5DB");
        Label("HomeSpeechHint").Text="连接中，连接成功后将开麦…";
        int minutes=liveDesktop && length.SelectedIndex==2?10:liveDesktop && length.SelectedIndex==1?5:2;
        liveDeadline=DateTime.UtcNow.AddMinutes(minutes);
        Send(new {type="cloud.open",serial=liveSerial,consent=true,desktop=liveDesktop,desktopConsent=liveDesktop,minutes=minutes,monitor=monitor,displayKey=displayKey,localOnly=false,key=key.Password,model=model.Text.Trim()});
        key.Clear();
        if(liveSerial!=0)livePoll.Start();
    }
    void LiveMessage(Msg m) {
        if(liveSerial==0 || Value(m,"serial")!=liveSerial.ToString())return;
        if(!liveDesktop && (!main.IsActive || quitting || running)) { CloseLive();return; }
        string kind=Value(m,"kind"),text=Value(m,"text");
        if(liveDesktop){
            if(kind=="error" || kind=="timeout" || kind=="off"){
                End(kind=="error"?"实时桌面连接异常，已停止共享。":"实时共享已结束。");return;
            }
            if(kind=="interrupt")speech.Interrupt();
            if(kind=="heard" || kind=="reply" || kind=="notice")Label("State").Text=text;
            if(kind=="reply")speech.Speak(text);
            if(kind=="ready" && liveMic==null){
                liveMic=new LiveMic();
                try {liveMic.Begin();ShowVoice();Label("State").Text="正在共享屏幕与麦克风，F9 停止。";}
                catch {End("无法启动麦克风，共享已停止。");}
            }
            return;
        }
        if(kind=="ready" && liveMic==null) {
            liveMic=new LiveMic();
            try {liveMic.Begin();ShowVoice();}
            catch {CloseLive();Label("HomeSpeechHint").Text="麦克风不可用，可继续打字。";}
        } else if(kind=="interrupt") {speech.Interrupt();Label("HomeSpeechHint").Text="已打断回复，正在听…";}
        else if(kind=="preview" && liveMic!=null)Label("HomeSpeechHint").Text="回复中 · "+text;

        else if(kind=="draft" && liveMic!=null && !String.IsNullOrWhiteSpace(text))SpeechWords(text);
        else if(kind=="reply" && liveMic!=null && !String.IsNullOrWhiteSpace(text))speech.Speak(text);
        else if(kind=="partial" && liveMic!=null)Label("HomeSpeechHint").Text="云端收音中 · "+text.Substring(0,Math.Min(text.Length,40));
        else if(kind=="error" || kind=="timeout" || kind=="off") {
            CloseLive();
            if(kind=="error")Label("HomeSpeechHint").Text="云端连接失败，请检查模型和密钥。可继续打字。";
        }
    }
    bool Capturing { get { return liveSerial!=0 || speech.Listening || finalSent; } }
    void ShowVoice() {
        if(liveDesktop){
            Label("VoiceMode").Text="共享屏幕与麦克风 · F9 停止";
            Find<StackPanel>("TaskVoice").Visibility=Visibility.Collapsed;
            B("Pause").IsEnabled=false;
            return;
        }
        bool live=speech.Listening, playing=speech.Speaking;
        B("HomeMic").Content=live?"停止听写":retrySpeech?"重试听写":"开始听写";
        B("HomeMic").Background=ColorOf(live?"#FFE1E6":"#E9EFF9");
        B("HomeMic").Foreground=ColorOf(live?"#932038":"#25416B");
        B("HomeSpeak").Content=playing?"停止朗读":"朗读结果";
        Label("HomeSpeechHint").Text=live?"听写中 · 90 秒无新句子会关麦。请核对后手动开始。":
            playing?"正在本机朗读，麦克风已关。":"本机听写只填写草稿，请核对后手动开始。";
        if(liveMic!=null)Label("HomeSpeechHint").Text="云端收音中 · 仅追加草稿，失焦关麦。";
        Find<StackPanel>("TaskVoice").Visibility=questionId==null?Visibility.Visible:Visibility.Collapsed;
        B("TaskMic").Content=finalSent?"取消听写":live?"关闭麦克风":retrySpeech?"重试听写":"开启麦克风";
        B("TaskMic").Background=ColorOf(Capturing?"#B93448":"#354E75");
        B("TaskSpeak").Content=playing?"停止朗读":"朗读进度";
        var mode=Label("VoiceMode");
        mode.Text=finalSent?"已关麦 · 等待结果":live?(speechSerial>0?"正在听写":"正在聆听"):playing?"正在朗读":"麦克风已关";
        mode.Foreground=ColorOf(live?"#87E4CF":"#B3CBEE");
        Label("TaskSpeechHint").Text=finalSent?(paused?"任务已暂停，正在处理听写结果。":"已关麦，等待任务暂停。"):
            !live?"":paused?"任务已暂停。说出新要求，或关闭麦克风后手动继续。":
            speechSerial>0?"正在打断任务。请说出新要求，等待暂停确认。":
            "开口会请求暂停。说「再帮我」「改成」或「交接」，核对草稿后手动继续。";
        EnableVoice();
    }
    void EnableVoice() {
        if(liveDesktop){B("Pause").IsEnabled=false;return;}
        bool available=running && questionId==null && B("Stop").IsEnabled && !quitting;
        bool ready=available && pauseReady && !String.IsNullOrEmpty(taskId);
        // Do not resume the old goal while listening, waiting for the checkpoint,
        // or receiving a transcript after the microphone has closed.
        B("Pause").IsEnabled=ready && speechSerial==0 && !(paused && Capturing);
        B("TaskSpeak").IsEnabled=available && !finalSent;
        B("TaskMic").IsEnabled=available && (Capturing || ready);
        B("InterruptSpeech").Visibility=paused || Capturing?Visibility.Collapsed:Visibility.Visible;
        B("InterruptSpeech").IsEnabled=ready && !paused && !Capturing;
    }
    void StopVoice(bool forceCancel=false) {
        CloseLive();
        string run=speechRun ?? (forceCancel ? taskId : null);
        speechRun=null;
        speechSerial=0;
        finalSent=false;
        retrySpeech=false;
        speechTimeout.Stop();
        homeIdle.Stop();
        speech.Stop();
        ShowVoice();
        if(running && !quitting && !String.IsNullOrEmpty(run)) sendVoice(new {type="speech.cancel",runId=run});
    }
    void VoiceProblem(string message) {
        bool retry=Capturing || speechRun!=null;
        StopVoice();
        retrySpeech=retry;
        ShowVoice();
        Label(running?"TaskSpeechHint":"HomeSpeechHint").Text=message;
    }
    void ReleaseCapture() {
        if(Capturing || retrySpeech)StopVoice();
    }
    void ToggleMic() {
        if(Capturing) { StopVoice();return; }
        if(quitting || questionId!=null)return;
        if(running) {
            if(!B("TaskMic").IsEnabled)return;
            speechRun=taskId;
        }
        retrySpeech=false;
        speech.Start();
        if(!running && speech.Listening)homeIdle.Start();
    }
    void ExpireHomeMic() {
        homeIdle.Stop();
        if(!running && speech.Listening && !quitting && speechRun==null) {
            StopVoice();
            Label("HomeSpeechHint").Text="90 秒未收到新句子，已关麦并保留草稿。";
        }
    }
    void InterruptSpeech() {
        // A deliberate button press can interrupt before the speech recognizer
        // is warmed up. Natural speech in listening mode still uses Detected.
        if(!running || quitting || questionId!=null || !B("InterruptSpeech").IsEnabled)return;
        ToggleMic();
        SpeechDetected();
    }
    void ToggleRead() {
        if(speech.Speaking) { speech.Interrupt();return; }
        if(quitting || questionId!=null || (running && !B("TaskSpeak").IsEnabled))return;
        bool progress=running;
        string text=progress ? Label("State").Text+" "+Label("Plan").Text : Label("Result").Text;
        if(String.IsNullOrWhiteSpace(text))return;
        StopVoice();
        if(progress==running)speech.Speak(text);
    }
    bool CurrentSpeech {
        get { return running && !quitting && questionId==null && Capturing && speechRun!=null && speechRun==taskId; }
    }
    void SpeechDetected() {
        if(!CurrentSpeech || finalSent || speechSerial!=0)return;
        speechSerial=++speechSequence;
        speechTimeout.Stop();
        speechTimeout.Start();
        sendVoice(new {type="speech.begin",runId=speechRun,serial=speechSerial});
        if(CurrentSpeech)ShowVoice();
    }
    void RejectedSpeech(string candidate) {
        // A recognizer hypothesis is never a command or an editable goal.
        // It must not be sent to the worker, included in TTS or retained in history.
        if(!speech.Listening || quitting || finalSent || questionId!=null)return;
        if(running && CurrentSpeech && !String.IsNullOrWhiteSpace(candidate)) {
            string sample=candidate.Trim().Replace('\r',' ').Replace('\n',' ').Replace('\t',' ');
            if(sample.Length>24)sample=sample.Substring(0,Char.IsHighSurrogate(sample[23])?23:24)+"…";
            VoiceProblem("未听清，可能是「"+sample+"」。未采用，请重试或手动操作。");
        } else VoiceProblem("未听清，未修改草稿。请点「重试听写」或手动输入。");
    }
    void PartialSpeech(string text) {
        if(!speech.Listening || quitting || finalSent || questionId!=null ||
           (running && !CurrentSpeech) || String.IsNullOrWhiteSpace(text))return;
        if(CurrentSpeech && speechSerial>0) {
            if(text.Length<=2000)sendVoice(new {type="speech.partial",runId=speechRun,serial=speechSerial,text=text});
        }
        string preview=text.Trim().Replace('\r',' ').Replace('\n',' ');
        if(preview.Length>48)preview=preview.Substring(0,Char.IsHighSurrogate(preview[47])?47:48)+"…";
        Label(running?"TaskSpeechHint":"HomeSpeechHint").Text="识别中 · "+preview;
    }
    void TentativeSpeech(string text) {
        if(!speech.Listening || quitting || finalSent)return;
        if(!running && speechRun==null && !String.IsNullOrWhiteSpace(text)) {
            SpeechWords(text);
            if(speech.Listening)Label("HomeSpeechHint").Text="听写可能有误，请核对草稿后手动开始。";
            return;
        }
        VoiceProblem("未听清，麦克风已关。可点「重试听写」或改用文字。");
    }
    void SpeechWords(string text) {
        if((!speech.Listening && liveMic==null) || quitting)return;
        if(!running && speechRun==null && Find<StackPanel>("Home").Visibility==Visibility.Visible) {
            var goal=TBox("Goal");
            string separator=goal.Text.Length==0?"":Find<CheckBox>("Staged").IsChecked==true?"\r\n":" ";
            if(goal.Text.Length+separator.Length+text.Length>goal.MaxLength) {
                VoiceProblem("内容超过 2000 字，已停止听写并保留原稿。");return;
            }
            int start=goal.Text.Length;
            changingGoal=true;
            try { goal.AppendText(separator+text); }
            finally { changingGoal=false; }
            homeIdle.Stop();
            homeIdle.Start();
            dictatedStarts.Push(start);
            B("UndoHomeSpeech").Visibility=Visibility.Visible;
            goal.ScrollToEnd();
            return;
        }
        if(!CurrentSpeech || finalSent)return;
        // Some installed recognizers deliver a final without a speech-onset event.
        if(speechSerial==0)SpeechDetected();
        if(!CurrentSpeech || speechSerial==0)return;
        finalSent=true;
        // Preserve only the serial until the worker has a safe checkpoint.
        // No audio is needed while the old action is winding down.
        speech.Stop();
        sendVoice(new {type="speech.final",runId=speechRun,serial=speechSerial,text=text});
    }
    void SpeechReply(Msg m) {
        if(!CurrentSpeech || !finalSent || speechSerial<=0 || Value(m,"runId")!=speechRun ||
           Value(m,"serial")!=speechSerial.ToString())return;
        StopVoice();
        if(!running || !paused)return;
        var hint=Label("TaskSpeechHint");
        if(Value(m,"type")=="speech.notice") { hint.Text=Value(m,"message");return; }
        var input=TBox("Revision");
        string text=Value(m,"text").Trim(), revision=Value(m,"revision");
        if(input.Text.Length!=0 && priorRevisionMode!=null && revision=="append" && RevisionMode!="handoff" &&
           Find<StackPanel>("ReviseBox").Visibility==Visibility.Visible && text.Length>0 &&
           input.Text.Length+2+text.Length<=input.MaxLength) {
            int start=input.Text.Length;
            string mode=priorRevisionMode;
            input.AppendText("\r\n"+text);
            lastPhrase=start;
            priorRevisionMode=mode;
            RefreshDraft();
            input.ScrollToEnd();
            hint.Text="已追加末句，核对后再继续。";
            return;
        }
        if(input.Text.Length!=0) { hint.Text="已保留原草稿，未写入听写内容。";return; }
        if(Find<StackPanel>("ReviseBox").Visibility!=Visibility.Visible || text.Length==0 || text.Length>input.MaxLength ||
           (revision!="append" && revision!="replace" && revision!="handoff") ||
           (revision=="handoff" && (Find<CheckBox>("Handoff").Visibility!=Visibility.Visible || text.Length>360))) {
            hint.Text="当前无法填入这条要求，请手动检查任务。";return;
        }
        string previous=RevisionMode;
        RevisionMode=revision;
        input.Text=text;
        priorRevisionMode=previous;
        RefreshDraft();
        hint.Text="请核对听写内容，再点「改后继续」。";
    }

    [DllImport("user32.dll")] static extern bool SetWindowDisplayAffinity(IntPtr h,uint flags);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr h,int id,uint modifiers,uint key);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr h,int id);
    bool hotkey;
    IntPtr barHandle;
    IntPtr MonitorHook(IntPtr h,int msg,IntPtr a,IntPtr b,ref bool handled) {
        if (msg == 0x21) { handled=true; return new IntPtr(3); } // MA_NOACTIVATE
        if (msg == 0x312 && a.ToInt32()==91 && running) { handled=true; Stop(); }
        return IntPtr.Zero;
    }

    bool savedLog;
    ListBox Entries { get { return Find<ListBox>("LogList"); } }
    Msg Entry { get { var row=Entries.SelectedItem as ListBoxItem; return row==null?null:row.Tag as Msg; } }
    void FillLog(Msg m) {
        savedLog=Flag(m,"persistent");
        Entries.Items.Clear();
        foreach(Msg item in (System.Collections.IEnumerable)m["items"]) Entries.Items.Add(new ListBoxItem { Content=Value(item,"title"), Tag=item, Padding=new Thickness(8,5,8,5) });
        Entries.SelectedIndex=Entries.Items.Count>0?0:-1;
        B("ClearLog").IsEnabled=Entries.Items.Count>0;
        B("SaveLog").Content=savedLog?"关闭并清空":"开启本地保存";
        Label("LogCount").Text=Entries.Items.Count+" / 30 条";
        Label("LogInfo").Text=(savedLog?"已开启明文保存，本机用户可见。关闭保存会清空历史。":"仅保留在本次运行中。开启后，新记录会以明文保存到本机。")+Value(m,"warning");
        ShowEntry();
    }
    void ShowEntry(){
        B("LoadLog").IsEnabled=Entry!=null && Flag(Entry,"reusable");
        B("PinLog").IsEnabled=B("LoadLog").IsEnabled;
        B("PinLog").Content=Entry!=null && Flag(Entry,"pinned")?"取消固定":"固定为模板";
        B("RemoveLog").IsEnabled=Entry!=null;
        TBox("LogDetail").Text=Entry==null?"暂无可显示的记录。":Value(Entry,"replay");
    }
    void ShowArchive(){
        Navigate(false);
        Find<StackPanel>("Home").Visibility=Visibility.Collapsed;
        Find<StackPanel>("ArchivePage").Visibility=Visibility.Visible;
        B("Tasks").Background=ColorOf("Transparent");
        B("Archive").Background=ColorOf("#28446F");
        Label("LogInfo").Text="正在加载…";
        ShowEntry();
    }
    void Navigate(bool settings) {
        ShowScores(true);
        StopVoice();
        ClearGoalUndo();
        Find<StackPanel>("ArchivePage").Visibility=Visibility.Collapsed;
        B("Archive").Background=ColorOf("Transparent");
        Entries.Items.Clear();
        TBox("LogDetail").Clear();
        Find<StackPanel>("Home").Visibility = settings ? Visibility.Collapsed : Visibility.Visible;
        Find<StackPanel>("Settings").Visibility = settings ? Visibility.Visible : Visibility.Collapsed;
        B("Tasks").Background = ColorOf(settings ? "Transparent" : "#28446F");
        B("Models").Background = ColorOf(settings ? "#28446F" : "Transparent");
        if (settings) {
            loading=true;
            TBox("Report").Text="Desktop Pilot 3.6.9 · Windows x64 · profile v1 · "+(profile==null?"无可用配置":
                "protocol="+profile.Protocol+" · localOnly="+profile.LocalOnly+" · review="+!String.IsNullOrEmpty(profile.ReviewModel))+
                "\nhttps://github.com/linkpain/dsh-desktop-pilot/releases";
            Combo("Protocol").SelectedIndex=profile==null ? 0 : profile.Protocol;
            TBox("Endpoint").Text=profile==null ? Value(presets[0],"endpoint") : profile.Endpoint;
            MatchProvider();
            ResetCatalog();
            TBox("Model").Text=profile==null ? "" : profile.Model;
            Secret.Password=key;
            Find<Expander>("Budgets").IsExpanded=profile!=null && (profile.CallLimit>0 || profile.TokenLimit>0 || profile.PriceRate>0 || profile.CostLimit>0);
            Combo("ReviewService").SelectedIndex=profile==null ? 0 : Math.Max(0,Math.Min(2,profile.ReviewService));
            TBox("ReviewModel").Text=profile==null ? "" : profile.ReviewModel;
            TBox("FastModel").Text=profile==null ? "" : profile.FastModel;
            Combo("RouteMode").SelectedIndex=profile==null ? 0 : Math.Max(0,Math.Min(4, profile.RouteMode));
            Find<CheckBox>("LocalOnly").IsChecked=profile!=null && profile.LocalOnly;
            TBox("BackupModel").Text=profile==null ? "" : profile.BackupModel;
            TBox("CallLimit").Text=profile==null ? "0" : profile.CallLimit.ToString();
            TBox("TokenLimit").Text=profile==null ? "0" : profile.TokenLimit.ToString();
            TBox("PriceRate").Text=profile==null ? "0" : profile.PriceRate.ToString();
            TBox("CostLimit").Text=profile==null ? "0" : profile.CostLimit.ToString();
            Find<CheckBox>("Stream").IsChecked=profile==null || profile.Stream;
            Find<CheckBox>("Keep").IsChecked=profile!=null && !String.IsNullOrEmpty(profile.ProtectedKey);
            loading=false;
            Notice(TestHint);
        } else {
            Secret.Clear();
            Label("ModelLabel").Text=profile==null ? "尚未配置视觉模型" : profile.Model;
            Label("ModelLabel").ToolTip=profile==null ? null : profile.Endpoint;
            Find<System.Windows.Shapes.Ellipse>("Dot").Fill=ColorOf(profile==null ? "#D89629" : "#147D69");
            B("Choose").Content=profile==null ? "配置模型" : "切换模型";
        }
    }
    void Notice(string text) { Label("Notice").Text=text; }
    void MatchProvider() {
        int match=Array.FindIndex(presets,p=>Value(p,"protocol")==Selected(Combo("Protocol")) &&
            Value(p,"endpoint")==TBox("Endpoint").Text.Trim().TrimEnd('/'));
        Combo("Provider").SelectedIndex=match+1;
    }
    void ResetCatalog() {
        catalog.Clear();
        ComboBox box=Combo("Catalog");
        box.Items.Clear();
        box.Items.Add(new ComboBoxItem{Content="获取后选择模型",IsEnabled=false});
        box.SelectedIndex=0;
        box.IsEnabled=false;
    }
    void RouteChanged() {
        ShowScores(true);
        Secret.Clear();
        ResetCatalog();
        TBox("Model").Clear();
        foreach(string id in new[]{"FastModel","ReviewModel","BackupModel"})TBox(id).Clear();
        Notice("接口已切换，请核对地址和密钥。"+TestHint);
    }
    void ChooseProvider() {
        if(loading || Combo("Provider").SelectedIndex<0)return;
        int row=Combo("Provider").SelectedIndex-1;
        loading=true;
        if(row>=0) {
            var item=presets[row];
            foreach(ComboBoxItem option in Combo("Protocol").Items)
                if((string)option.Tag==Value(item,"protocol"))Combo("Protocol").SelectedItem=option;
            TBox("Endpoint").Text=Value(item,"endpoint");
        } else TBox("Endpoint").Clear();
        loading=false;
        RouteChanged();
    }
    void ShowModels(Msg response) {
        ResetCatalog();
        ComboBox box=Combo("Catalog");
        int vision=0;
        foreach(Msg row in (System.Collections.IEnumerable)response["models"]) {
            string id=Value(row,"id");
            bool known=row["image"] is bool, supports=Flag(row,"image");
            string label=supports?"支持图片":known?"不支持图片":"图片能力未知";
            if(supports)vision++;
            catalog[id]=box.Items.Count;
            box.Items.Add(new ComboBoxItem{Content=label+"  ·  "+id, ToolTip=id, Tag=id, IsEnabled=!known||supports});
        }
        int count=catalog.Count;
        ((ComboBoxItem)box.Items[0]).Content=count>0?"选择模型  ·  "+count+(Flag(response,"truncated")?"+":""):"目录为空，可手填";
        box.IsEnabled=count>0;
        SyncModel();
        Notice("获取 "+count+" 个模型，"+vision+" 个标注支持图片。"+TestHint);
    }
    void SyncModel() {
        if(loading)return;
        int index;
        ComboBox box=Combo("Catalog");
        int next=catalog.TryGetValue(TBox("Model").Text.Trim(),out index)?index:0;
        if(box.SelectedIndex!=next)box.SelectedIndex=next;
        Notice(TestHint);
    }
    Profile Draft(bool listing=false) {
        int parsedCallLimit;
        if(!Int32.TryParse(TBox("CallLimit").Text,out parsedCallLimit) || parsedCallLimit<0 || parsedCallLimit>1000) { Notice("请检查请求上限（0 不限）");return null; }
        int parsedTokenLimit;
        if(!Int32.TryParse(TBox("TokenLimit").Text,out parsedTokenLimit) || parsedTokenLimit<0 || parsedTokenLimit>100000000) { Notice("请检查Token 阈值（0 不限）");return null; }
        int parsedPriceRate;
        if(!Int32.TryParse(TBox("PriceRate").Text,out parsedPriceRate) || parsedPriceRate<0 || parsedPriceRate>100000000) { Notice("请检查每百万 Token 估价（分）");return null; }
        int parsedCostLimit;
        if(!Int32.TryParse(TBox("CostLimit").Text,out parsedCostLimit) || parsedCostLimit<0 || parsedCostLimit>100000000) { Notice("请检查费用阈值（分，0 不限）");return null; }
        var p=new Profile {Protocol=Combo("Protocol").SelectedIndex, Endpoint=TBox("Endpoint").Text.Trim(),
            ReviewService=Combo("ReviewService").SelectedIndex,
            ReviewModel=TBox("ReviewModel").Text.Trim(),
            FastModel=TBox("FastModel").Text.Trim(),
            RouteMode=Combo("RouteMode").SelectedIndex,
            LocalOnly=Find<CheckBox>("LocalOnly").IsChecked==true,
            BackupModel=TBox("BackupModel").Text.Trim(),
            CallLimit=parsedCallLimit,
            TokenLimit=parsedTokenLimit,
            PriceRate=parsedPriceRate,
            CostLimit=parsedCostLimit,
            Model=TBox("Model").Text.Trim(), Stream=Find<CheckBox>("Stream").IsChecked==true};
        Uri uri;
        if (!Uri.TryCreate(p.Endpoint,UriKind.Absolute,out uri) || String.IsNullOrWhiteSpace(uri.Host)
            || p.Endpoint.IndexOfAny(new char[]{'@','?','#','\\',' ','\n','\r','\t'})>=0
            || !(uri.Scheme=="https" || (uri.Scheme=="http" && (uri.Host=="localhost" || uri.Host=="127.0.0.1" || uri.Host=="[::1]")))) {
            Notice("请输入 HTTPS 接口地址，或本机 HTTP 地址。地址中不能包含密钥和查询参数。"); return null;
        }
        if(p.LocalOnly && !uri.IsLoopback) { Notice("本机模式只允许回环地址。");return null; }
        if(listing)return p;
        int index;
        if(catalog.TryGetValue(p.Model,out index) && !((ComboBoxItem)Combo("Catalog").Items[index]).IsEnabled) {
            Notice("所选模型不支持图片输入，请切换模型。");return null;
        }
        if (p.Model.Length==0) { Notice("请填写服务商提供的视觉模型 ID。"); return null; }
        return p;
    }
    void Save() {
        var p=Draft(); if(p==null)return;
        if(p.CostLimit>0 && p.PriceRate==0) {Notice("请填写每百万 Token 估价。");return;}
        if(p.RouteMode==4 && (p.ReviewModel=="" || p.ReviewModel==p.Model || p.ReviewModel==p.BackupModel)) {
            Notice("精准策略需要与主模型、备用模型不同的复核模型。");return;
        }
        try {
            var token=Secret.Password.Trim();
            p.Remember(Find<CheckBox>("Keep").IsChecked==true ? token : "");
            p.Save();Forget();profile=p;key=token;Navigate(false);
            Label("Result").Text="已保存配置。请在开始前确认目标窗口可见，关闭不想分享的内容。";
            Label("History").Text=Label("Count").Text="";
            TBox("Goal").Focus();
        } catch { Notice("保存失败，请核对原配置格式、版本、目录权限和加密服务。"); }
    }
    object Request(string action,Profile p,string token) {
        var protocol=(ComboBoxItem)Combo("Protocol").Items[p.Protocol];
        return new {type=action, protocol=(string)protocol.Tag,endpoint=p.Endpoint,model=p.Model,stream=p.Stream,
            costLimit=p.CostLimit,
            priceRate=p.PriceRate,
            tokenLimit=p.TokenLimit,
            guideAutoReview=Find<CheckBox>("AutoReview").IsChecked==true,
            callLimit=p.CallLimit,
            backupModel=p.BackupModel,
            localOnly=p.LocalOnly,
            routeMode=new string[]{"standard","auto","fast","economy","precise"}[p.RouteMode],
            fastModel=p.FastModel,
            reviewService=p.ReviewService==1?"ollama":p.ReviewService==2?"lmstudio":"primary",
            reviewModel=p.ReviewModel,
            staged=action=="start" && Find<CheckBox>("Staged").IsChecked==true,
            followUpTo=action=="start" && Find<CheckBox>("Follow").IsChecked==true?memoryId:null,
            key=token,mode=Selected(Combo("Mode")),monitor=Combo("Display").SelectedIndex,
            displayKey=action=="start"?Selected(Combo("Display")):null,command=action=="start"?TBox("Goal").Text.Trim():""};
    }
    void Probing(bool active) {
        Combo("Catalog").IsEnabled=!active && catalog.Count>0;
        foreach (var n in new[]{"Tasks","Save","Probe","Provider","Fetch","Protocol","Model","Endpoint","ApiKey","PickFast","ReviewService","ReviewModel","FastModel","RouteMode","LocalOnly","BackupModel","CallLimit","TokenLimit","PriceRate","CostLimit","Stream","Keep","Models"})
            Find<Control>(n).IsEnabled=!active;
    }
    void Fetch() {
        var p=Draft(true);if(p==null)return;
        ResetCatalog();
        Notice("正在获取模型列表…");
        Probing(true);
        Send(Request("models",p,Secret.Password.Trim()));
    }
    void Probe() {
        var p=Draft(); if(p==null)return;
        scores.Remove(p.Model);
        ShowScores();
        Notice("正在测试连接、看图与 JSON 输出…");
        Probing(true);
        Send(Request("probe",p,Secret.Password.Trim()));
    }
    void ReloadDisplays(DesktopPilot.Display[] displays) {
        ComboBox box=Combo("Display");
        box.Items.Clear();
        for (int i=0;i<Math.Min(8,displays.Length);i++) {
            var d=displays[i];
            string label=String.Format("{0} · {1}×{2} · {3}%", d.Primary?"主屏":"屏幕 "+i,
                d.Bounds.Width,d.Bounds.Height,Math.Round(d.Dpi*100.0/96));
            box.Items.Add(new ComboBoxItem { Tag=d.Key, Content=label, ToolTip=label });
        }
        box.SelectedIndex=0;
    }
    void Start() {
        if (running) return;
        StopVoice();
        if (profile==null) { Navigate(true);return; }
        if (String.IsNullOrWhiteSpace(TBox("Goal").Text)) { Label("Result").Text="请先输入任务。"; TBox("Goal").Focus();return; }
        try {
            var screens=DesktopPilot.Display.All();
            var box=Combo("Display");
            int index=box.SelectedIndex;
            if(index<0 || index>=screens.Length || screens[index].Key!=Selected(box) ||
               Math.Min(8,screens.Length)!=box.Items.Count) {
                ReloadDisplays(screens);
                Label("Result").Text="屏幕布局或缩放已变化，请重新选择显示器。";
                return;
            }
        } catch { Label("Result").Text="无法确认当前显示器，请检查屏幕设置。";return; }
        ClearGoalUndo();
        running=true;
        taskId=null;
        paused=false;
        Label("Count").Text=Label("History").Text=Label("Turns").Text=Label("Plan").Text="";
        Label("Trail").Visibility=Visibility.Collapsed;
        Label("State").Text="正在准备本机组件…";
        Label("Kind").Text=modes[Combo("Mode").SelectedIndex];
        B("Pause").Content="暂停"; pauseReady=false;
        B("Stop").IsEnabled=true;
        ResetQuestion();
        bar.Left=Math.Max(0,SystemParameters.WorkArea.Right-bar.Width-22);
        bar.Top=SystemParameters.WorkArea.Top+24;
        main.Hide();bar.Show();
        hotkey=RegisterHotKey(barHandle,91,0x4000,0x78);
        submittedGoal=lastGoal=TBox("Goal").Text.Trim();
        var request=Request("start",profile,key);
        Conversation(null,"0");
        ResetRevision();
        Find<StackPanel>("ReviseBox").Visibility=Visibility.Collapsed;
        Send(request);
    }
    void Stop() {
        if (!running) return;
        if(liveDesktop){ End("实时桌面已停止。");return; }
        B("Stop").IsEnabled=false;
        pauseReady=false;ResetQuestion();
        StopVoice(true);
        if(!running)return;
        Label("State").Text="正在停止…"; Send(new {type="stop"});
    }
    void ResetQuestion() {
        questionId=null;
        Find<Border>("Approval").Visibility=Visibility.Collapsed;
        ShowVoice();
    }
    void Answer(bool approve) {
        if(questionId==null)return;
        string id=questionId;
        ResetQuestion();
        Send(new {type="answer",id=id,approved=approve});
    }
    void End(string text) {
        if (hotkey) { UnregisterHotKey(barHandle,91);hotkey=false; }
        running=false;paused=false;pauseReady=false;StopVoice();ResetQuestion();ResetRevision();
        bar.Hide();main.Show();main.Activate();
        Label("Result").Text=text;
    }
    void Send(object data) {
        try {
            runtime.Start(main.Dispatcher);
            runtime.Send(data);
        } catch {
            runtime.Dispose();
            Fail("运行组件启动或通信失败，请重新打开应用，检查本机临时目录和 Windows PowerShell。");
        }
    }
    void Fail(string msg) {
        Probing(false);
        if(running) End(msg);
        else { Label("Result").Text=msg;Notice(msg); }
    }
    string lastCue;
    static string ProgressCue(string phase, int steps) {
        if(phase=="done")return "任务已结束，请查看结果。";
        if(phase=="error")return "任务出错，请查看提示。";
        if(phase=="thinking" && steps>0 && steps%3==0)return "已执行 "+steps+" 步，正在检查。";
        return "";
    }
    void Announce(Msg m) {
        int step;
        Int32.TryParse(Value(m,"step"),out step);
        string cue=ProgressCue(Value(m,"phase"),step);
        string id=Value(m,"runId")+":"+cue;
        if(cue=="" || lastCue==id || Capturing || speech.Speaking || paused || quitting || questionId!=null ||
           Find<CheckBox>("AutoSpeak").IsChecked!=true)return;
        lastCue=id;
        speech.Speak(cue);
    }
    void Receive(Msg m) {
        string message=Value(m,"message");
        switch(Value(m,"type")) {
            case "cloud": LiveMessage(m); break;
            case "speech.cue":
                if(speech.Listening && !finalSent && CurrentSpeech && Value(m,"runId")==speechRun &&
                    Value(m,"serial")==speechSerial.ToString() && questionId==null) {
                    var hint=Label("TaskSpeechHint");
                    if(hint.Text.StartsWith("识别中 · "))hint.Text=Value(m,"cue")+" · "+hint.Text.Substring(6);
                }
                break;
            case "dictation":
            case "speech.notice": SpeechReply(m);break;
            case "history":
                if(running || Find<StackPanel>("ArchivePage").Visibility!=Visibility.Visible)break;
                if(!String.IsNullOrEmpty(Value(m,"draft"))) {
                    Find<CheckBox>("Staged").IsChecked=false;
                    Find<CheckBox>("Follow").IsChecked=false;
                    Preview();
                    Navigate(false);
                    TBox("Goal").Text=Value(m,"draft");
                    TBox("Goal").Focus();
                } else FillLog(m);
                break;
            case "intent":
                if(!running && memoryId!=null && memoryId==Value(m,"runId") && Value(m,"sequence")==intentSequence.ToString()) {
                    string hint=Value(m,"intent");
                    Find<CheckBox>("Follow").Content=hint=="supplement"?"补充要求 · 勾选附带摘要":hint=="follow"?"建议追问 · 勾选附带摘要":
                        hint=="reply"?"回答问题 · 勾选附带摘要":hint=="cancel"?"没有暂停的任务":"追问上次任务 · 勾选附带摘要";
                }
                break;
            case "exit": Fail("运行组件已退出，请重新启动应用。");break;
            case "models":
                Probing(false);
                ShowModels(m);
                break;
            case "probe":
                Probing(false);
                int ms;
                if(Flag(m,"matched") && Int32.TryParse(Value(m,"elapsedMs"),out ms) && ms>=0) {
                    scores[TBox("Model").Text.Trim()]=ms;
                    ShowScores();
                }
                string result=Flag(m,"matched")?"色块识别和 JSON 输出通过":Flag(m,"json")?"JSON 通过，颜色识别失败":"未按要求返回 JSON，无法确认看图能力";
                string transport=Flag(m,"sse")?"SSE":Flag(m,"streamRequested")?"未返回 SSE，可关闭流式":"JSON";
                Notice("已连接  ·  "+result+"  ·  "+transport+"  ·  "+Value(m,"elapsedMs")+" ms");
                break;
            case "problem":
                if(!Flag(m,"busy"))Fail(message);
                else { Label("State").Text=(String.IsNullOrEmpty(Value(m,"nextCue"))?"":Value(m,"nextCue")+" · ")+message+(String.IsNullOrEmpty(Value(m,"activeModel"))?"":" · "+Value(m,"activeModel"));pauseReady=questionId==null;EnableVoice(); }
                break;
            case "ask":
                if(!running || !B("Stop").IsEnabled || String.IsNullOrEmpty(Value(m,"id")))break;
                string kind=Value(m,"kind");
                questionId=Value(m,"id");
                if(!liveDesktop)StopVoice();
                if(!running)break;
                Label("PromptTitle").Text=kind=="consent"?"确认共享屏幕":kind=="guide"?"请按提示操作":"请确认这一步";
                Label("Question").Text=Value(m,"question");
                B("Yes").Content=kind=="guide"?"我已操作，复查":kind=="consent"?"允许本次共享":"允许本步";
                B("No").Content=kind=="guide"?"结束引导":"拒绝";
                pauseReady=false;
                Find<StackPanel>("ReviseBox").Visibility=Visibility.Collapsed;
                Find<Border>("Approval").Visibility=Visibility.Visible;
                break;
            case "answered":
                if(Value(m,"id")==questionId)ResetQuestion();
                break;
            case "memory":
                if(!running && memoryId!=null && Value(m,"runId")==memoryId)Preview(Value(m,"text"));
                break;
            case "status":
                if(Value(m,"phase")=="idle") { if(!running) Label("Result").Text=message;break; }
                if(!running || liveDesktop)break;
                if(taskId!=null && taskId!=Value(m,"runId")) {
                    StopVoice();
                    ResetRevision();
                    lastGoal=null;
                }
                if(!running)break;
                taskId=Value(m,"runId");
                var reviews=Value(m,"reviews");
                Label("Turns").Text=Label("Count").Text=(!String.IsNullOrEmpty(Value(m,"stageLabel"))?Value(m,"stageLabel"):Value(m,"turn")+" 轮 · "+Value(m,"step")+" 步")+
                    (String.IsNullOrEmpty(reviews)||reviews=="0"?"":" · 复核 "+reviews+" 轮");
                if(!String.IsNullOrEmpty(Value(m,"metering")))Label("Count").Text=Value(m,"metering");
                Label("History").Text=Value(m,"actions");
                Label("StageReview").Text=Value(m,"stageReview");
                Find<ScrollViewer>("StageReviewBox").Visibility=Label("StageReview").Text.Length>0?Visibility.Visible:Visibility.Collapsed;
                var trail=Label("Trail");
                trail.Text=Value(m,"trail");
                trail.ToolTip=trail.Text;
                trail.Visibility=trail.Text.Length==0?Visibility.Collapsed:Visibility.Visible;
                Label("Plan").Text=Value(m,"progress");
                Label("State").Text=message+(String.IsNullOrEmpty(Value(m,"activeModel"))?"":" · "+Value(m,"activeModel"));
                paused=Flag(m,"paused");
                if(paused && Flag(m,"canRevise"))lastGoal=Value(m,"pausedGoal");
                bool canRevise=paused && Flag(m,"canRevise");
                Find<StackPanel>("ReviseBox").Visibility=canRevise && questionId==null?Visibility.Visible:Visibility.Collapsed;
                Find<CheckBox>("Handoff").Visibility=Flag(m,"canHandoff")?Visibility.Visible:Visibility.Collapsed;
                if(canRevise)RefreshDraft();
                else if(TBox("Revision").Text.Length>0 || RevisionMode!="replace")ResetRevision();
                if(!paused)B("Pause").Content="暂停";
                pauseReady=questionId==null && (paused || Value(m,"phase")!="starting");
                if(Capturing)ShowVoice();else EnableVoice();
                if(Flag(m,"ended")&&!paused){
                    Conversation(taskId,Value(m,"memoryCount"),Flag(m,"awaitingReply"));
                    if(Flag(m,"retryFollowUp")){
                        message+="  上轮对话已保留，检查要求后可重新追问。";
                        Find<CheckBox>("Follow").IsChecked=true;
                    } else if(memoryId!=null){TBox("Goal").Clear();Find<CheckBox>("Staged").IsChecked=false;}
                    bool quiet=Capturing || questionId!=null;
                    End(message);
                    if(!quiet)Announce(m);
                } else if(!paused)Announce(m);
                else speech.Interrupt();
                break;
        }
    }
    void ShowLicenses() {
        StopVoice();
        var w=new Window {Owner=main,Title="Desktop Pilot 3.6.9  ·  MIT",Width=620,Height=470,WindowStartupLocation=WindowStartupLocation.CenterOwner};
        w.Content=new TextBox {Text=Resources.Read("MIT")+"\n\nNode.js 24.19.0\n\n"+Resources.Read("NODE_LICENSE"),
            IsReadOnly=true,VerticalScrollBarVisibility=ScrollBarVisibility.Auto,TextWrapping=TextWrapping.Wrap,Padding=new Thickness(18)};
        w.ShowDialog();
    }
    public Pilot(PilotSpeech source=null, Action<object> voiceSender=null) {
        speech=source ?? new PilotSpeech();
        sendVoice=voiceSender ?? Send;
        livePoll.Tick+=delegate{PollLive();};
        B("Live").Click+=delegate{OpenLive();};
        speech.Changed+=ShowVoice;
        speech.SignalHint+=msg=>{
            if(speech.Listening && !finalSent && questionId==null)
                Label(running?"TaskSpeechHint":"HomeSpeechHint").Text=msg;
        };
        speech.Problem+=VoiceProblem;
        speech.Detected+=SpeechDetected;
        speech.Partial+=PartialSpeech;
        speech.Recognized+=SpeechWords;
        speech.Uncertain+=TentativeSpeech;
        speech.RejectedCandidate+=RejectedSpeech;
        homeIdle.Tick+=delegate{ExpireHomeMic();};
        speechTimeout.Tick+=delegate {
            if(CurrentSpeech && speechSerial!=0)VoiceProblem("听写超时，麦克风已关。请核对当前任务，可重试听写。");
        };
        Find<CheckBox>("AutoSpeak").Unchecked+=delegate{speech.Interrupt();};
        B("InterruptSpeech").Click+=delegate{InterruptSpeech();};
        foreach(string name in new[]{"TaskMic","HomeMic"}) B(name).Click+=delegate{ToggleMic();};
        foreach(string name in new[]{"TaskSpeak","HomeSpeak"}) B(name).Click+=delegate{ToggleRead();};
        ShowVoice();
        try { ReloadDisplays(DesktopPilot.Display.All()); }
        catch { Label("Result").Text="暂时无法读取显示器，请检查显示设置。"; }
        runtime.Received=Receive;
        B("Archive").Click+=delegate{ShowArchive();Send(new {type="history",history="list"});};
        Entries.SelectionChanged+=delegate{ShowEntry();};
        B("LoadLog").Click+=delegate{
            if(Entry==null)return;
            if(TBox("Goal").Text.Length>0 && MessageBox.Show(main,"用历史目标替换当前输入？","载入新草稿",MessageBoxButton.YesNo)!=MessageBoxResult.Yes)return;
            Send(new {type="history",history="draft",id=Value(Entry,"id")});
        };
        foreach(var name in new[]{"PageDraft","WindowDraft","NoteDraft"}) {
            B(name).Click+=(sender,args)=>{
                if(running || (TBox("Goal").Text.Length>0 && MessageBox.Show(main,"用模板替换当前输入？","载入草稿",MessageBoxButton.YesNo)!=MessageBoxResult.Yes))return;
                Find<CheckBox>("Staged").IsChecked=false;
                Find<CheckBox>("Follow").IsChecked=false;
                Preview();
                Navigate(false);
                TBox("Goal").Text=((Button)sender).Content.ToString();
                TBox("Goal").Focus();
            };
        }
        B("PinLog").Click+=delegate{
            if(Entry!=null)Send(new {type="history",history="pin",id=Value(Entry,"id"),enabled=!Flag(Entry,"pinned")});
        };
        B("RemoveLog").Click+=delegate{
            if(Entry!=null && MessageBox.Show(main,"删除所选历史记录？","任务历史",MessageBoxButton.YesNo)==MessageBoxResult.Yes)
                Send(new {type="history",history="remove",id=Value(Entry,"id")});
        };
        B("ClearLog").Click+=delegate{
            if(MessageBox.Show(main,"确定清空全部历史记录？","任务历史",MessageBoxButton.YesNo)==MessageBoxResult.Yes)
                Send(new {type="history",history="clear"});
        };
        B("SaveLog").Click+=delegate{
            if(MessageBox.Show(main,savedLog?"关闭保存并清空全部历史记录？":"以明文保存之后的记录，当前 Windows 用户可以读取。确定开启？","任务历史",MessageBoxButton.YesNo)==MessageBoxResult.Yes)
                Send(new {type="history",history="persistent",enabled=!savedLog});
        };
        B("Tasks").Click+=delegate{Navigate(false);};
        B("Models").Click+=delegate{Navigate(true);};
        B("Choose").Click+=delegate{Navigate(true);};
        B("Licenses").Click+=delegate{ShowLicenses();};
        B("Save").Click+=delegate{Save();};B("Probe").Click+=delegate{Probe();};
        B("Run").Click+=delegate{Start();};B("Stop").Click+=delegate{Stop();};
        B("Yes").Click+=delegate{Answer(true);};B("No").Click+=delegate{Answer(false);};
        B("Forget").Click+=delegate {Forget();};
        B("ReviewMemory").Click+=delegate {
            StopVoice();
            if(reviewing)Preview();
            else if(!running && memoryId!=null)Send(new {type="memory",runId=memoryId});
        };
        B("UndoHomeSpeech").Click+=delegate{UndoHomeSpeech();};
        B("UndoSpeech").Click+=delegate{UndoSpeech();};
        // A pending utterance belongs to the task and editor mode in which it began.
        foreach(string name in new[]{"Staged","Follow","AppendGoal","Handoff"}) {
            string boxName=name;
            RoutedEventHandler changed=delegate {
                ReleaseCapture();
                if(boxName=="Staged" || boxName=="Follow")ClearGoalUndo();
                else RefreshDraft();
            };
            var box=Find<CheckBox>(name);
            box.Checked+=changed;
            box.Unchecked+=changed;
        }
        Find<CheckBox>("Staged").Checked+=delegate{Find<CheckBox>("Follow").IsChecked=false;};
        Find<CheckBox>("Follow").Checked+=delegate{Find<CheckBox>("Staged").IsChecked=false;B("Run").Content=awaitingReply?"回答问题    →":"发送追问    →"; TBox("Goal").Focus();};
        Find<CheckBox>("Follow").Unchecked+=delegate{B("Run").Content="开始任务    →";};
        Find<CheckBox>("Handoff").Checked+=delegate{Find<CheckBox>("AppendGoal").IsChecked=false;};
        Find<CheckBox>("AppendGoal").Checked+=delegate{Find<CheckBox>("Handoff").IsChecked=false;};
        B("EditPrevious").Click+=delegate {
            if(!paused || String.IsNullOrEmpty(lastGoal))return;
            var input=TBox("Revision");
            Find<CheckBox>("AppendGoal").IsChecked=false;
            Find<CheckBox>("Handoff").IsChecked=false;
            input.Text=lastGoal;input.Focus();input.SelectAll();
        };
        TBox("Revision").TextChanged+=delegate {
            if(paused)ReleaseCapture();
            lastPhrase=-1;
            if(priorRevisionMode!=null) {
                priorRevisionMode=null;
                Label("TaskSpeechHint").Text="";
            }
            RefreshDraft();
        };
        B("Pause").Click+=delegate{
            if(liveDesktop)return;
            if(!B("Pause").IsEnabled)return;
            pauseReady=false;
            StopVoice(paused);
            if(!running)return;
            string replacement=TBox("Revision").Text.Trim();
            if(paused && replacement.Length==0 && Find<CheckBox>("Handoff").IsChecked==true) {
                Label("State").Text="请填写手动操作说明，或取消交接。";pauseReady=true;EnableVoice();return;
            }
            if(paused && replacement.Length>0 && Find<StackPanel>("ReviseBox").Visibility==Visibility.Visible)
                Send(new {type="resume",runId=taskId,replacement=replacement,revision=RevisionMode});
            else Send(new {type=paused?"resume":"pause",runId=taskId});
        };
        TBox("Goal").TextChanged+=delegate {
            if(!changingGoal) {
                ClearGoalUndo();
                if(!running)ReleaseCapture();
            }
            ++intentSequence;
            if(!running && memoryId!=null) Send(new {type="suggest",runId=memoryId,text=TBox("Goal").Text,sequence=intentSequence});
            Label("Placeholder").Visibility=TBox("Goal").Text.Length==0?Visibility.Visible:Visibility.Collapsed;};
        TBox("Goal").PreviewKeyDown+=(s,e)=>{if(e.Key==Key.Enter && Keyboard.Modifiers==ModifierKeys.Control){e.Handled=true;Start();}};
        Combo("Mode").SelectionChanged+=delegate{Label("ModeHint").Text=descriptions[Combo("Mode").SelectedIndex];};
        Combo("Display").SelectionChanged+=delegate {Forget();};
        Combo("Mode").SelectionChanged+=delegate {Forget();};
        Label("ModeHint").Text=descriptions[0];
        Combo("Provider").Items.Add("自定义接口");
        foreach(var preset in presets) Combo("Provider").Items.Add(Value(preset,"name"));
        Combo("Provider").SelectionChanged+=delegate { ChooseProvider(); };
        Combo("Protocol").SelectionChanged+=delegate {
            if(loading)return;
            loading=true;
            var preset=Array.Find(presets,p=>Value(p,"protocol")==Selected(Combo("Protocol")));
            TBox("Endpoint").Text=Value(preset,"endpoint");
            MatchProvider();
            loading=false;
            RouteChanged();
        };
        TBox("Endpoint").TextChanged+=delegate {
            if(loading)return;
            loading=true;MatchProvider();loading=false;
            RouteChanged();
        };
        B("PickFast").Click+=delegate{if(best!=null)TBox("FastModel").Text=best;};
        Secret.PasswordChanged+=delegate {if(!loading){ShowScores(true);ResetCatalog();Notice(TestHint);}};
        B("Fetch").Click+=delegate {Fetch();};
        TBox("Model").TextChanged+=delegate {SyncModel();};
        Find<CheckBox>("Stream").Click+=delegate {ShowScores(true);Notice(TestHint);};
        Combo("Catalog").SelectionChanged+=delegate {
            if(loading || Combo("Catalog").SelectedIndex<=0)return;
            string id=Selected(Combo("Catalog"));
            if(TBox("Model").Text.Trim()!=id)TBox("Model").Text=id;
        };
        bar.SourceInitialized+=delegate{
            barHandle=new WindowInteropHelper(bar).Handle;
            HwndSource.FromHwnd(barHandle).AddHook(MonitorHook);
            SetWindowDisplayAffinity(barHandle,0x11);
        };
        Find<DockPanel>("Handle").MouseLeftButtonDown+=(s,e)=>{ if(e.LeftButton==MouseButtonState.Pressed)bar.DragMove(); };
        bar.SizeChanged+=delegate {bar.Top=Math.Max(SystemParameters.WorkArea.Top,Math.Min(bar.Top,SystemParameters.WorkArea.Bottom-bar.ActualHeight));};
        bar.Closing+=(s,e)=>{if(!quitting){e.Cancel=true;Stop();}};
        main.Deactivated+=delegate{if(!running)ReleaseCapture();};
        bar.Deactivated+=delegate{if(running && !liveDesktop)ReleaseCapture();};
        bar.StateChanged+=delegate{if(bar.WindowState==WindowState.Minimized){if(liveDesktop)Stop();else StopVoice();}};
        main.StateChanged+=delegate{if(main.WindowState==WindowState.Minimized)StopVoice();};
        main.Closing+=delegate{quitting=true;StopVoice();speech.Dispose();runtime.Dispose();bar.Close();};
    }
    void Run(Application app) {
        try {
            profile=Profile.Load();
            if(profile!=null){key=profile.Unlock();Label("Result").Text="已载入上次的模型配置。开始任务时请确认共享范围。";}
        } catch {profile=null;Label("Result").Text="无法读取原配置，请先核对版本并备份本机 profile.json。";}
        Navigate(false);
        app.MainWindow=main;
        app.ShutdownMode=ShutdownMode.OnMainWindowClose;
        app.Run(main);
    }
    static void Render(Window w,string name) {
        var area=(FrameworkElement)w.Content;
        Size size=new Size(864,618);
        if(w.SizeToContent==SizeToContent.Height) {
            area.Measure(new Size(w.Width,Double.PositiveInfinity));
            size=new Size(w.Width,Math.Ceiling(area.DesiredSize.Height));
        }
        area.Measure(size);area.Arrange(new Rect(size));area.UpdateLayout();
        var bitmap=new RenderTargetBitmap((int)size.Width,(int)size.Height,96,96,PixelFormats.Pbgra32);
        bitmap.Render(area);
        var enc=new PngBitmapEncoder();
        enc.Frames.Add(BitmapFrame.Create(bitmap));
        using(var f=new FileStream(name,FileMode.CreateNew,FileAccess.Write))enc.Save(f);
    }
    int SelfTest() {
        if(!PilotSpeech.SelfTest())return 20;
        Environment.SetEnvironmentVariable("DESKTOP_PILOT_SELF_TEST","1");
        var p=new Profile{Endpoint="http://127.0.0.1:1234/v1",Model="offline"};
        if(Profile.Parse("{\"Protocol\":1}").ProfileVersion!=1)return 91;
        try { Profile.Parse("{\"ProfileVersion\":2}");return 92; } catch(InvalidDataException) {}
        p.Remember("local-self-test");
        if(p.Unlock()!="local-self-test")return 11;
        Navigate(true);
        Secret.Password="temporary";
        Combo("Provider").SelectedIndex=4;
        if(Secret.Password.Length!=0 || Selected(Combo("Protocol"))!="gemini" || !TBox("Endpoint").Text.Contains("googleapis.com"))return 16;
        var demo=new Msg{{"models",new object[]{new Msg{{"id","vision"},{"image",true}},new Msg{{"id","text"},{"image",false}}}}};
        ShowModels(demo);
        Combo("Catalog").SelectedIndex=1;
        if(Draft()==null || Draft().Model!="vision")return 17;
        TBox("Model").Text="text";
        if(Draft()!=null)return 18;
        TBox("Endpoint").Text=p.Endpoint;
        if(catalog.Count!=0 || TBox("Model").Text.Length!=0)return 19;
        Navigate(false);
        int code=12;
        var frame=new DispatcherFrame();
        var timer=new DispatcherTimer{Interval=TimeSpan.FromSeconds(40)};
        timer.Tick+=delegate{frame.Continue=false;};
        runtime.Received=delegate(Msg m) {
            string type=Value(m,"type");
            if(type=="ready") runtime.Send(new {type="check"});
            if(type=="checked" && !Flag(m,"synthetic")) {code=21;frame.Continue=false;return;}
            if(type=="checked") runtime.Send(new {type="start",mode="guide",protocol="chat",model=p.Model,endpoint=p.Endpoint,command="离线验证"});
            if(type=="ask" && Value(m,"kind")=="consent") {
                Receive(m);
                if(questionId==null || !Label("Question").Text.Contains("127.0.0.1") ||
                    Find<Border>("Approval").Visibility!=Visibility.Visible) {
                    code=15;frame.Continue=false;return;
                }
                code=13;Answer(false);
            }
            if(type=="exit"||type=="problem"){code=14;frame.Continue=false;}
            if(type=="status"&&Flag(m,"ended")) {
                if(code==13 && Value(m,"message").Contains("未授权"))code=0;
                frame.Continue=false;
            }
        };
        try {
            running=true;
            bar.Opacity=0;bar.ShowInTaskbar=false;bar.Show();
            timer.Start();runtime.Start(main.Dispatcher);Dispatcher.PushFrame(frame);
        } finally {timer.Stop();runtime.Dispose();quitting=true;bar.Close();}
        return code;
    }
    void TestVoiceControls(System.Collections.Generic.List<Msg> sent) {
        if(ProgressCue("paused",3)!="" || ProgressCue("thinking",2)!="" || ProgressCue("thinking",3)=="" ||
           ProgressCue("done",1)=="" || Find<CheckBox>("AutoSpeak").IsChecked==true)throw new Exception("Progress cue guard");
        // Mock devices and a recording transport only. Exercise actual UI handlers
        // without opening audio endpoints or starting a model or desktop task.
        Func<Msg> last=()=>sent[sent.Count-1];
        Func<Msg> reply=()=>new Msg{{"type","dictation"},{"runId",taskId},{"serial",speechSerial},
                                    {"revision","append"},{"text","只读取标题，不点击。"}};
        Receive(new Msg{{"type","status"},{"runId","voice-example"},{"phase","running"},
            {"message","正在检查当前窗口。"},{"turn",2},{"step",1}});
        if(!B("InterruptSpeech").IsEnabled || Capturing)throw new Exception("Unexpected idle capture state");
        var probe=new Msg{{"runId","voice-example"},{"phase","thinking"},{"step",3}};
        Announce(probe);
        if(speech.Speaking)throw new Exception("Default announcement");
        Find<CheckBox>("AutoSpeak").IsChecked=true;
        Announce(probe);
        if(!speech.Speaking)throw new Exception("Missing step announcement");
        speech.Interrupt();
        Announce(probe);
        if(speech.Speaking)throw new Exception("Duplicate step announcement");
        Find<CheckBox>("AutoSpeak").IsChecked=false;
        Render(bar,"interrupt.png");
        ToggleRead();
        int before=sent.Count;
        B("InterruptSpeech").RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        SpeechDetected(); SpeechDetected(); InterruptSpeech();
        if(!speech.Listening || speech.Speaking || sent.Count!=before+1 || Value(last(),"type")!="speech.begin" ||
           B("Pause").IsEnabled || !Label("TaskSpeechHint").Text.Contains("正在打断"))
            throw new Exception("Interrupt must preempt playback and signal once without waiting for words");
        Render(bar,"interrupting.png");
        var departure=reply();
        ReleaseCapture();
        SpeechWords("迟到的指令");
        Receive(departure);
        if(Capturing || speechSerial!=0 || Value(last(),"type")!="speech.cancel" || TBox("Revision").Text!="")
            throw new Exception("Capture continued after focus loss");
        ToggleMic();
        Render(bar,"listening.png");
        SpeechDetected();
        TentativeSpeech("停止任务");
        if(Capturing || !running || Value(last(),"type")!="speech.cancel" || B("TaskMic").Content.ToString()!="重试听写" ||
           !Label("TaskSpeechHint").Text.Contains("未听清"))
            throw new Exception("Tentative command should only cancel recognition");
        ToggleMic();
        SpeechDetected();
        if(Value(last(),"type")!="speech.begin" || speechSerial<=0 || Value(last(),"runId")!=taskId)
            throw new Exception("Missing voice onset");
        var stale=reply();
        SpeechWords("第一句");
        Receive(new Msg{{"type","status"},{"runId","voice-example"},{"phase","paused"},{"paused",true},
            {"ended",true},{"canRevise",true},{"canHandoff",true},{"pausedGoal","检查窗口标题"},
            {"message","听到插话，已暂停。请检查屏幕后手动继续。"},{"turn",2},{"step",1}});
        if(speech.Listening || !finalSent || !paused || !running || B("Pause").IsEnabled ||
           B("TaskMic").Content.ToString()!="取消听写" || !Label("TaskSpeechHint").Text.Contains("已暂停"))
            throw new Exception("Interrupted task resumed before dictation arrived");
        ToggleMic();
        if(Value(last(),"type")!="speech.cancel" || speechSerial!=0 || speech.Listening || !B("Pause").IsEnabled)
            throw new Exception("Voice cancellation failed");
        ToggleMic();
        SpeechDetected();
        int attempt=sent.Count;
        RejectedSpeech("停止任务");
        SpeechWords("停止任务");
        if(Capturing || !paused || sent.Count!=attempt+1 || Value(last(),"type")!="speech.cancel" || last().ContainsKey("text") ||
           TBox("Revision").Text.Length!=0 || !Label("TaskSpeechHint").Text.Contains("可能是「停止任务」") ||
           !B("TaskMic").IsEnabled || B("TaskMic").Content.ToString()!="重试听写" || !B("Pause").IsEnabled)
            throw new Exception("Rejected command issued an action or overwrote the draft");
        Render(bar,"voice-retry.png");
        B("TaskMic").RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        if(!speech.Listening || Label("TaskSpeechHint").Text.Contains("停止任务"))throw new Exception("Retry kept the previous candidate");
        SpeechWords("补充，只读取标题，不点击。");
        if(Value(last(),"type")!="speech.final" || speechSerial<=Convert.ToInt64(stale["serial"]) ||
           Value(sent[sent.Count-2],"type")!="speech.begin")throw new Exception("Missing onset fallback");
        Receive(stale);
        var wrong=reply();wrong["runId"]="old";Receive(wrong);
        if(speech.Listening || !finalSent || TBox("Revision").Text!="")throw new Exception("Accepted stale dictation");
        var delayed=reply();
        TBox("Revision").Text="手动输入";Receive(delayed);
        if(TBox("Revision").Text!="手动输入" || Capturing)throw new Exception("Lost typed revision");
        ToggleMic();
        SpeechWords("补充，请查看单价");
        Receive(reply());
        if(TBox("Revision").Text!="手动输入" || priorRevisionMode!=null)throw new Exception("Draft collision");
        TBox("Revision").Clear();
        Receive(delayed);
        if(TBox("Revision").Text!="")throw new Exception("Delayed speech survived manual edit");
        ToggleMic();SpeechDetected();SpeechWords("暂停");
        var notice=reply();notice["type"]="speech.notice";notice["message"]="请手动继续。";Receive(notice);
        if(speech.Listening || Label("TaskSpeechHint").Text!="请手动继续。" || !paused)
            throw new Exception("Voice notice not handled");
        ToggleMic();SpeechWords("第一句");Receive(reply());
        ToggleMic();SpeechWords("第二句");var second=reply();second["text"]="只看今天";Receive(second);
        if(!TBox("Revision").Text.EndsWith("只看今天") || !paused)throw new Exception("Missing second phrase");
        UndoSpeech();
        if(TBox("Revision").Text!="只读取标题，不点击。")throw new Exception("Lost first phrase");
        UndoSpeech();
        foreach(string revision in new[]{"replace","handoff"}) {
            RevisionMode="append";
            ToggleMic();SpeechWords("只读取标题，不点击。");
            var edit=reply();edit["revision"]=revision;Receive(edit);
            if(TBox("Revision").Text=="" || Find<CheckBox>("AppendGoal").IsChecked==true ||
               Find<CheckBox>("Handoff").IsChecked!=(revision=="handoff") || !paused)
                throw new Exception("Incorrect voice revision");
            if(Label("DraftMode").Text!="语音草稿 · "+(revision=="handoff"?"交接说明":"替换目标"))
                throw new Exception("Incorrect voice draft label");
            B("UndoSpeech").RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            if(!paused || RevisionMode!="append" || TBox("Revision").Text.Length!=0 || !B("Pause").IsEnabled ||
               B("UndoSpeech").Visibility!=Visibility.Collapsed)throw new Exception("Failed to undo voice draft");
        }
        RevisionMode="replace";
        ToggleMic();SpeechDetected();SpeechWords("补充，只读取标题，不点击。");
        Receive(reply());
        if(speech.Listening || !paused || Find<CheckBox>("AppendGoal").IsChecked!=true ||
           TBox("Revision").Text!="只读取标题，不点击。" || B("Pause").Content.ToString()!="改后继续")
            throw new Exception("Missing editable voice draft");
        if(Label("DraftMode").Text!="语音草稿 · 补充要求" || B("UndoSpeech").Visibility!=Visibility.Visible)
            throw new Exception("Missing voice draft controls");
        Render(bar,"voice-draft.png");
        TBox("Revision").AppendText("手动修正");
        UndoSpeech();
        if(!TBox("Revision").Text.EndsWith("手动修正") || B("UndoSpeech").Visibility!=Visibility.Collapsed)
            throw new Exception("Late undo overwrote revised text");
        Receive(new Msg{{"type","status"},{"runId","different-task"},{"phase","paused"},{"paused",true},
            {"canRevise",true},{"message","请检查当前窗口。"}});
        if(TBox("Revision").Text.Length!=0 || TBox("Revision").CanUndo || RevisionMode!="replace")
            throw new Exception("Revision leaked to new task");
        ToggleRead();
        if(!speech.Speaking || speech.Listening)throw new Exception("Invalid playback state");
        ToggleMic();
        if(speech.Speaking || !speech.Listening)throw new Exception("Cannot interrupt playback");
        SpeechDetected();
        Receive(new Msg{{"type","ask"},{"id","offline"},{"kind","guide"},{"question","请核实当前步骤。"}});
        if(speech.Listening || speechSerial!=0 || B("TaskMic").IsEnabled || Value(last(),"type")!="speech.cancel")
            throw new Exception("Microphone active during confirmation");
        ToggleMic();ToggleRead();InterruptSpeech();Receive(delayed);
        if(speech.Listening || speech.Speaking || TBox("Revision").Text.Length!=0)
            throw new Exception("Confirmation must reject voice controls");
        ResetQuestion();
        ToggleRead();
        if(!speech.Speaking)throw new Exception("Cannot read status");
        Receive(new Msg{{"type","ask"},{"id","offline-read"},{"kind","consent"},{"question","确认授权。"}});
        if(speech.Speaking || B("TaskSpeak").IsEnabled)throw new Exception("Playback continued into prompt");
    }
    [STAThread] public static int Main(string[] args) {
        bool test=args.Length>0;
        try {
            SetProcessDPIAware();
            var app=new Application();
            if(test && args[0]=="--render-test"){
                if(!PilotSpeech.SelfTest())return 20;
                var sent=new System.Collections.Generic.List<Msg>();
                var json=new System.Web.Script.Serialization.JavaScriptSerializer();
                var ui=new Pilot(PilotSpeech.ForRenderTest(),data=>sent.Add(json.Deserialize<Msg>(json.Serialize(data))));
                ui.scores["a"]=350;ui.scores["b"]=90;ui.ShowScores();
                if(ui.best!="b")throw new Exception("Probe ranking");
                ui.ShowScores(true);
                if(ui.best!=null)throw new Exception("Stale probe ranking");
                Render(ui.main,"home.png");
                var goal=ui.TBox("Goal");
                // A synthetic handle-free mic exercises draft and blur without opening the device.
                ui.liveSerial=99;
                ui.liveMic=new LiveMic();
                ui.SpeechWords("只读草稿");
                ui.ReleaseCapture();
                if(ui.liveMic!=null || ui.liveSerial!=0 || ui.running || goal.Text!="只读草稿" || sent.Count!=0)
                    throw new Exception("Cloud voice leaked out of draft mode");
                ui.Receive(new Msg{{"type","cloud"},{"kind","draft"},{"text","迟到"},{"serial",99}});
                if(goal.Text!="只读草稿")throw new Exception("Stale cloud voice");
                goal.Text="查看订单";
                ui.ToggleMic();ui.PartialSpeech("打开");
                if(goal.Text!="查看订单" || sent.Count!=0 || !ui.Label("HomeSpeechHint").Text.Contains("打开"))
                    throw new Exception("Interim transcript escaped preview");
                ui.TentativeSpeech("核对总价");ui.SpeechWords("不要付款");
                if(ui.running || sent.Count!=0 || goal.Text!="查看订单 核对总价 不要付款")
                    throw new Exception("Home voice must only append text");
                Render(ui.main,"dictation.png");
                ui.B("UndoHomeSpeech").RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                if(goal.Text!="查看订单 核对总价" || ui.speech.Listening)throw new Exception("Per-phrase undo failed");
                ui.UndoHomeSpeech();
                if(goal.Text!="查看订单" || ui.B("UndoHomeSpeech").Visibility!=Visibility.Collapsed)
                    throw new Exception("Undo failed to preserve typed prefix");
                ui.ToggleMic();
                ui.Find<CheckBox>("Staged").IsChecked=true;
                ui.SpeechWords("已过期");
                if(goal.Text!="查看订单" || ui.speech.Listening)throw new Exception("Stale goal after mode switch");
                ui.ToggleMic();ui.SpeechWords("核对总价");
                if(goal.Text!="查看订单\r\n核对总价")throw new Exception("No stage separator");
                ui.UndoHomeSpeech();
                if(goal.Text!="查看订单")throw new Exception("Undo left an empty stage");
                ui.Find<CheckBox>("Staged").IsChecked=false;
                ui.ToggleMic();ui.SpeechWords("核对总价");
                goal.AppendText("手写");ui.UndoHomeSpeech();
                if(goal.Text!="查看订单 核对总价手写" || ui.speech.Listening)
                    throw new Exception("Home voice undo overwrote a manual correction");
                int beforeReject=sent.Count;
                ui.ToggleMic();ui.RejectedSpeech("改为其他目标");
                if(ui.Capturing || sent.Count!=beforeReject || goal.Text!="查看订单 核对总价手写" ||
                   ui.Label("HomeSpeechHint").Text.Contains("其他目标"))
                    throw new Exception("A rejected candidate entered the idle task");
                ui.ToggleMic();
                if(!ui.homeIdle.IsEnabled)throw new Exception("Missing idle timer");
                string saved=goal.Text;
                ui.ExpireHomeMic();ui.SpeechWords("迟到");
                if(ui.homeIdle.IsEnabled || ui.speech.Listening || saved!=goal.Text)throw new Exception("Idle draft changed");
                ui.ToggleMic();ui.ReleaseCapture();ui.SpeechWords("忽略迟到内容");
                if(ui.Capturing || goal.Text.Contains("迟到"))throw new Exception("Continued dictation after deactivation");
                ui.ToggleMic();
                ui.ShowArchive();
                if(ui.speech.Listening)throw new Exception("Microphone still active outside tasks");
                ui.TBox("Goal").Clear();
                ui.FillLog(new Msg{{"items",new Msg[]{new Msg{{"title","打开记事本 · 完成"},{"reusable",true},{"replay","2 轮 · 1 步 · 2 次请求\n\n第 1 步   open_app"}}}}});
                if(ui.Entry==null || !ui.B("LoadLog").IsEnabled || String.IsNullOrEmpty(Value(ui.Entry,"title")))throw new Exception("Archive render failed");
                Render(ui.main,"archive.png");
                ui.Navigate(true);Render(ui.main,"models.png");
                ui.running=true;
                ui.Label("Kind").Text="引导模式";
                ui.Label("State").Text="请确认本次任务的共享范围。";
                ui.Receive(new Msg{{"type","ask"},{"id","example"},{"kind","consent"},
                    {"question","允许本次任务将指令和主屏幕截图发送至 http://127.0.0.1:1234/v1/chat/completions（demo-vision）吗？请先关闭敏感窗口。"}});
                Render(ui.bar,"monitor.png");
                ui.ResetQuestion();
                ui.Navigate(false);
                ui.Conversation("example","2");
                ui.Label("Result").Text="已找到编号 DP-2048 对应的文件。";
                Render(ui.main,"conversation.png");
                ui.Preview("1 · 当前文件的编号是什么？\n编号为 DP-2048。\n\n2 · 找到对应文件了吗？\n已找到编号 DP-2048 对应的文件。");
                Render(ui.main,"memory.png");
                ui.Receive(new Msg{{"type","status"},{"runId","revise-example"},{"trail","1 打开文件 → 2 选中目标"},{"paused",true},{"canRevise",true},{"ended",true},
                    {"phase","paused"},{"canHandoff",true},{"pausedGoal","选中文件"},{"message","已暂停。继续时会重新看屏并规划。"},{"step",1},{"turn",2}});
                ui.TBox("Revision").Text="只选中编号为 DP-2048 的文件，不要打开。";
                Render(ui.bar,"revise.png");
                ui.TBox("Revision").Clear();
                ui.Receive(new Msg{{"type","status"},{"runId","stage-example"},{"paused",true},{"canRevise",true},
                    {"phase","paused"},{"pausedGoal","只读当前窗口的标题。"},{"message","第 1/5 阶段已完成。核实结果后再继续。"},
                    {"stageLabel","阶段 2/5 · 4/30 轮 · 3/50 步"},{"turn",4},{"step",3},
                    {"stageReview","上一阶段结果\n已找到 DP-2048。\n\n下一阶段目标\n只读当前窗口的标题。"}});
                if(ui.Find<ScrollViewer>("StageReviewBox").Visibility!=Visibility.Visible)throw new Exception("Review hidden");
                Render(ui.bar,"stages.png");
                ui.TestVoiceControls(sent);
                ui.speech.Dispose();return 0;
            }
            var pilot=new Pilot();
            if(test && args[0]=="--self-test")return pilot.SelfTest();
            pilot.Run(app);return 0;
        } catch(Exception e) {
            if(test)Console.Error.WriteLine(e.ToString());
            else MessageBox.Show("启动失败，请检查 Windows 和 .NET Framework 环境。","Desktop Pilot");
            return 1;
        }
    }
}

// x64 capture for the explicit voice-only session. Poll prepared buffers on
// the dispatcher so shutdown and queueing are serialized without native callbacks.
sealed class LiveMic : IDisposable {
    [StructLayout(LayoutKind.Sequential,Pack=2)]
    struct Format { public ushort format, channels; public uint rate, bytes; public ushort block, bits, extra; }
    [StructLayout(LayoutKind.Sequential)]
    struct Header { public IntPtr data; public uint length, recorded; public IntPtr user; public uint flags, loops; public IntPtr next, reserved; }
    [DllImport("winmm.dll")] static extern int waveInOpen(out IntPtr h, uint device, ref Format format, IntPtr cb, IntPtr ctx, uint flags);
    [DllImport("winmm.dll")] static extern int waveInPrepareHeader(IntPtr h, IntPtr b, int size);
    [DllImport("winmm.dll")] static extern int waveInAddBuffer(IntPtr h, IntPtr b, int size);
    [DllImport("winmm.dll")] static extern int waveInStart(IntPtr h);
    [DllImport("winmm.dll")] static extern int waveInReset(IntPtr h);
    [DllImport("winmm.dll")] static extern int waveInUnprepareHeader(IntPtr h, IntPtr b, int size);
    [DllImport("winmm.dll")] static extern int waveInClose(IntPtr h);
    IntPtr handle;
    readonly IntPtr[] chunks=new IntPtr[8];
    readonly int size=Marshal.SizeOf(typeof(Header));
    int head, prepared;
    static void Check(int code) { if(code!=0)throw new IOException("无法读取麦克风"); }
    public void Begin() {
        Format f=new Format { format=1, channels=1, rate=16000, bytes=32000, block=2, bits=16 };
        Check(waveInOpen(out handle,UInt32.MaxValue,ref f,IntPtr.Zero,IntPtr.Zero,0));
        for(int i=0;i<chunks.Length;i++) {
            var p=chunks[i]=Marshal.AllocHGlobal(size+1600);
            Marshal.StructureToPtr(new Header { data=IntPtr.Add(p,size), length=1600 },p,false);
            Check(waveInPrepareHeader(handle,p,size));
            prepared++;
            Check(waveInAddBuffer(handle,p,size));
        }
        Check(waveInStart(handle));
    }
    public string Next() {
        IntPtr p=chunks[head];
        var header=(Header)Marshal.PtrToStructure(p,typeof(Header));
        if((header.flags & 1)==0)return null;
        if(header.recorded!=1600)throw new IOException();
        byte[] pcm=new byte[1600];
        Marshal.Copy(header.data,pcm,0,pcm.Length);
        Check(waveInAddBuffer(handle,p,size));
        head=(head+1)%chunks.Length;
        return Convert.ToBase64String(pcm);
    }
    public void Dispose() {
        if(handle==IntPtr.Zero)return;
        waveInReset(handle);
        for(int i=0;i<chunks.Length;i++)
            if(chunks[i]!=IntPtr.Zero && (i>=prepared || waveInUnprepareHeader(handle,chunks[i],size)==0))
                Marshal.FreeHGlobal(chunks[i]);
        waveInClose(handle);
        handle=IntPtr.Zero;
    }
}
