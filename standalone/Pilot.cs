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
    readonly Msg[] presets = new System.Web.Script.Serialization.JavaScriptSerializer().Deserialize<Msg[]>(Resources.Read("presets"));
    readonly System.Collections.Generic.Dictionary<string,int> catalog = new System.Collections.Generic.Dictionary<string,int>();
    const string TestHint = "测试只发送随机色块，不读取屏幕。服务商可能计费。";
    readonly string[] descriptions = { "只标注目标。你完成操作后点「我已操作」继续复查。", "根据当前屏幕给出下一步建议，不执行键鼠操作。", "通过 Windows 辅助功能操作控件，部分应用不支持。按键仍可能发往前台。", "会移动鼠标并输入文字。开始前请关闭敏感窗口，操作时请留意确认提示。" };
    readonly string[] modes = { "引导模式", "单步预览", "后台操作", "直接控制" };
    Profile profile;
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
            Combo("Protocol").SelectedIndex=profile==null ? 0 : profile.Protocol;
            TBox("Endpoint").Text=profile==null ? Value(presets[0],"endpoint") : profile.Endpoint;
            MatchProvider();
            ResetCatalog();
            TBox("Model").Text=profile==null ? "" : profile.Model;
            Secret.Password=key;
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
        Secret.Clear();
        ResetCatalog();
        TBox("Model").Clear();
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
        var p=new Profile {Protocol=Combo("Protocol").SelectedIndex, Endpoint=TBox("Endpoint").Text.Trim(),
            Model=TBox("Model").Text.Trim(), Stream=Find<CheckBox>("Stream").IsChecked==true};
        Uri uri;
        if (!Uri.TryCreate(p.Endpoint,UriKind.Absolute,out uri) || String.IsNullOrWhiteSpace(uri.Host)
            || p.Endpoint.IndexOfAny(new char[]{'@','?','#','\\',' ','\n','\r','\t'})>=0
            || !(uri.Scheme=="https" || (uri.Scheme=="http" && (uri.Host=="localhost" || uri.Host=="127.0.0.1" || uri.Host=="[::1]")))) {
            Notice("请输入 HTTPS 接口地址，或本机 HTTP 地址。地址中不能包含密钥和查询参数。"); return null;
        }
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
        try {
            var token=Secret.Password.Trim();
            p.Remember(Find<CheckBox>("Keep").IsChecked==true ? token : "");
            p.Save();Forget();profile=p;key=token;Navigate(false);
            Label("Result").Text="已保存配置。请在开始前确认目标窗口可见，关闭不想分享的内容。";
            Label("History").Text=Label("Count").Text="";
            TBox("Goal").Focus();
        } catch { Notice("保存失败，请检查 Windows 本机用户目录和加密服务。"); }
    }
    object Request(string action,Profile p,string token) {
        var protocol=(ComboBoxItem)Combo("Protocol").Items[p.Protocol];
        return new {type=action, protocol=(string)protocol.Tag,endpoint=p.Endpoint,model=p.Model,stream=p.Stream,
            staged=action=="start" && Find<CheckBox>("Staged").IsChecked==true,
            followUpTo=action=="start" && Find<CheckBox>("Follow").IsChecked==true?memoryId:null,
            key=token,mode=Selected(Combo("Mode")),monitor=Combo("Display").SelectedIndex,
            displayKey=action=="start"?Selected(Combo("Display")):null,command=action=="start"?TBox("Goal").Text.Trim():""};
    }
    void Probing(bool active) {
        Combo("Catalog").IsEnabled=!active && catalog.Count>0;
        foreach (var n in new[]{"Tasks","Save","Probe","Provider","Fetch","Protocol","Model","Endpoint","ApiKey","Stream","Keep","Models"})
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
        running=true;
        paused=false;
        Label("Count").Text=Label("History").Text=Label("Turns").Text=Label("Plan").Text="";
        Label("State").Text="正在准备本机组件…";
        Label("Kind").Text=modes[Combo("Mode").SelectedIndex];
        B("Pause").Content="暂停"; B("Pause").IsEnabled=false;
        B("Stop").IsEnabled=true;
        ResetQuestion();
        bar.Left=Math.Max(0,SystemParameters.WorkArea.Right-bar.Width-22);
        bar.Top=SystemParameters.WorkArea.Top+24;
        main.Hide();bar.Show();
        hotkey=RegisterHotKey(barHandle,91,0x4000,0x78);
        submittedGoal=lastGoal=TBox("Goal").Text.Trim();
        var request=Request("start",profile,key);
        Conversation(null,"0");
        TBox("Revision").Clear();
        Find<StackPanel>("ReviseBox").Visibility=Visibility.Collapsed;
        Send(request);
    }
    void Stop() {
        if (!running) return;
        B("Stop").IsEnabled=false;
        ResetQuestion(); B("Pause").IsEnabled=false;
        Label("State").Text="正在停止…"; Send(new {type="stop"});
    }
    void ResetQuestion() {
        questionId=null;
        Find<Border>("Approval").Visibility=Visibility.Collapsed;
    }
    void Answer(bool approve) {
        if(questionId==null)return;
        string id=questionId;
        ResetQuestion();
        Send(new {type="answer",id=id,approved=approve});
    }
    void End(string text) {
        if (hotkey) { UnregisterHotKey(barHandle,91);hotkey=false; }
        running=false;paused=false;ResetQuestion();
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
    void Receive(Msg m) {
        string message=Value(m,"message");
        switch(Value(m,"type")) {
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
                string result=Flag(m,"matched")?"色块识别和 JSON 输出通过":Flag(m,"json")?"JSON 通过，颜色识别失败":"未按要求返回 JSON，无法确认看图能力";
                string transport=Flag(m,"sse")?"SSE":Flag(m,"streamRequested")?"未返回 SSE，可关闭流式":"JSON";
                Notice("已连接  ·  "+result+"  ·  "+transport+"  ·  "+Value(m,"elapsedMs")+" ms");
                break;
            case "problem":
                if(!Flag(m,"busy"))Fail(message);
                else { Label("State").Text=message;B("Pause").IsEnabled=questionId==null; }
                break;
            case "ask":
                if(!running || String.IsNullOrEmpty(Value(m,"id")))break;
                string kind=Value(m,"kind");
                questionId=Value(m,"id");
                Label("PromptTitle").Text=kind=="consent"?"确认共享屏幕":kind=="guide"?"请按提示操作":"请确认这一步";
                Label("Question").Text=Value(m,"question");
                B("Yes").Content=kind=="guide"?"我已操作，复查":kind=="consent"?"允许本次共享":"允许本步";
                B("No").Content=kind=="guide"?"结束引导":"拒绝";
                B("Pause").IsEnabled=false;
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
                if(!running)break;
                taskId=Value(m,"runId");
                var reviews=Value(m,"reviews");
                Label("Turns").Text=Label("Count").Text=(!String.IsNullOrEmpty(Value(m,"stageLabel"))?Value(m,"stageLabel"):Value(m,"turn")+" 轮 · "+Value(m,"step")+" 步")+
                    (String.IsNullOrEmpty(reviews)||reviews=="0"?"":" · 复核 "+reviews+" 轮");
                Label("History").Text=Value(m,"actions");
                Label("StageReview").Text=Value(m,"stageReview");
                Find<ScrollViewer>("StageReviewBox").Visibility=Label("StageReview").Text.Length>0?Visibility.Visible:Visibility.Collapsed;
                Label("Plan").Text=Value(m,"progress");
                Label("State").Text=message;
                paused=Flag(m,"paused");
                if(paused && Flag(m,"canRevise"))lastGoal=Value(m,"pausedGoal");
                B("EditPrevious").IsEnabled=!String.IsNullOrEmpty(lastGoal) && String.IsNullOrEmpty(TBox("Revision").Text);
                Find<StackPanel>("ReviseBox").Visibility=paused && Flag(m,"canRevise")?Visibility.Visible:Visibility.Collapsed;
                Find<CheckBox>("Handoff").Visibility=Flag(m,"canHandoff")?Visibility.Visible:Visibility.Collapsed;
                if(!paused){Find<CheckBox>("Handoff").IsChecked=false;TBox("Revision").Clear();Find<CheckBox>("AppendGoal").IsChecked=false;}
                B("Pause").Content=paused?"继续":"暂停";
                B("Pause").IsEnabled=questionId==null && (paused || Value(m,"phase")!="starting");
                if(Flag(m,"ended")&&!paused){
                    Conversation(taskId,Value(m,"memoryCount"),Flag(m,"awaitingReply"));
                    if(Flag(m,"retryFollowUp")){
                        message+="  上轮对话已保留，检查要求后可重新追问。";
                        Find<CheckBox>("Follow").IsChecked=true;
                    } else if(memoryId!=null){TBox("Goal").Clear();Find<CheckBox>("Staged").IsChecked=false;}
                    End(message);
                }
                break;
        }
    }
    void ShowLicenses() {
        var w=new Window {Owner=main,Title="Desktop Pilot 2.4.12  ·  MIT",Width=620,Height=470,WindowStartupLocation=WindowStartupLocation.CenterOwner};
        w.Content=new TextBox {Text=Resources.Read("MIT")+"\n\nNode.js 24.19.0\n\n"+Resources.Read("NODE_LICENSE"),
            IsReadOnly=true,VerticalScrollBarVisibility=ScrollBarVisibility.Auto,TextWrapping=TextWrapping.Wrap,Padding=new Thickness(18)};
        w.ShowDialog();
    }
    public Pilot() {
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
            if(reviewing)Preview();
            else if(!running && memoryId!=null)Send(new {type="memory",runId=memoryId});
        };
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
            B("EditPrevious").IsEnabled=paused && TBox("Revision").Text.Length==0;
            if(paused) B("Pause").Content=String.IsNullOrWhiteSpace(TBox("Revision").Text)?"继续":"改后继续";
        };
        B("Pause").Click+=delegate{
            B("Pause").IsEnabled=false;
            string replacement=TBox("Revision").Text.Trim();
            if(paused && replacement.Length==0 && Find<CheckBox>("Handoff").IsChecked==true) {
                Label("State").Text="请填写手动操作说明，或取消交接。";B("Pause").IsEnabled=true;return;
            }
            if(paused && replacement.Length>0 && Find<StackPanel>("ReviseBox").Visibility==Visibility.Visible)
                Send(new {type="resume",runId=taskId,replacement=replacement,revision=Find<CheckBox>("Handoff").IsChecked==true?"handoff":Find<CheckBox>("AppendGoal").IsChecked==true?"append":"replace"});
            else Send(new {type=paused?"resume":"pause",runId=taskId});
        };
        TBox("Goal").TextChanged+=delegate {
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
        Secret.PasswordChanged+=delegate {if(!loading){ResetCatalog();Notice(TestHint);}};
        B("Fetch").Click+=delegate {Fetch();};
        TBox("Model").TextChanged+=delegate {SyncModel();};
        Find<CheckBox>("Stream").Click+=delegate {Notice(TestHint);};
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
        main.Closing+=delegate{quitting=true;runtime.Dispose();bar.Close();};
    }
    void Run(Application app) {
        try {
            profile=Profile.Load();
            if(profile!=null){key=profile.Unlock();Label("Result").Text="已载入上次的模型配置。开始任务时请确认共享范围。";}
        } catch {profile=null;Label("Result").Text="无法读取原配置，请重新配置模型和密钥。";}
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
        Environment.SetEnvironmentVariable("DESKTOP_PILOT_SELF_TEST","1");
        var p=new Profile{Endpoint="http://127.0.0.1:1234/v1",Model="offline"};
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
    [STAThread] public static int Main(string[] args) {
        bool test=args.Length>0;
        try {
            SetProcessDPIAware();
            var app=new Application();
            var ui=new Pilot();
            if(test && args[0]=="--self-test")return ui.SelfTest();
            if(test && args[0]=="--render-test"){
                Render(ui.main,"home.png");
                ui.ShowArchive();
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
                ui.Receive(new Msg{{"type","status"},{"paused",true},{"canRevise",true},{"ended",true},
                    {"phase","paused"},{"canHandoff",true},{"pausedGoal","选中文件"},{"message","已暂停。继续时会重新看屏并规划。"},{"step",1},{"turn",2}});
                ui.TBox("Revision").Text="只选中编号为 DP-2048 的文件，不要打开。";
                Render(ui.bar,"revise.png");
                ui.TBox("Revision").Clear();
                ui.Receive(new Msg{{"type","status"},{"runId","stage-example"},{"paused",true},{"canRevise",true},
                    {"phase","paused"},{"pausedGoal","只读当前窗口的标题。"},{"message","第 1/5 阶段已完成。核实结果后再继续。"},
                    {"stageLabel","阶段 2/5 · 4/30 轮 · 3/50 步"},{"turn",4},{"step",3},
                    {"stageReview","上一阶段结果\n已找到 DP-2048。\n\n下一阶段目标\n只读当前窗口的标题。"}});
                if(ui.Find<ScrollViewer>("StageReviewBox").Visibility!=Visibility.Visible)throw new Exception("Review hidden");
                Render(ui.bar,"stages.png");return 0;
            }
            ui.Run(app);return 0;
        } catch(Exception e) {
            if(test)Console.Error.WriteLine(e.ToString());
            else MessageBox.Show("启动失败，请检查 Windows 和 .NET Framework 环境。","Desktop Pilot");
            return 1;
        }
    }
}
