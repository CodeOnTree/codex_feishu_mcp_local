package main

import (
	"fmt"
	"os/exec"
	"strconv"
	"strings"
	"time"

	"github.com/lxn/walk"
	. "github.com/lxn/walk/declarative"
)

const (
	uiFontDisplay = "Segoe UI Variable Display"
	uiFontText    = "Segoe UI Variable Text"
	uiFontMono    = "Cascadia Code"
)

var (
	colorCanvas       = walk.RGB(242, 237, 230)
	colorCard         = walk.RGB(251, 247, 241)
	colorCardAlt      = walk.RGB(246, 240, 232)
	colorChip         = walk.RGB(242, 235, 225)
	colorInk          = walk.RGB(26, 36, 42)
	colorMuted        = walk.RGB(103, 113, 120)
	colorHeroStart    = walk.RGB(18, 38, 62)
	colorHeroEnd      = walk.RGB(46, 110, 103)
	colorHeroText     = walk.RGB(245, 241, 234)
	colorHeroAccent   = walk.RGB(232, 195, 122)
	colorSignalIdle   = walk.RGB(118, 96, 62)
	colorSignalBusy   = walk.RGB(183, 100, 44)
	colorSignalReady  = walk.RGB(38, 127, 95)
	colorSignalAlert  = walk.RGB(174, 75, 51)
	colorConsoleBG    = walk.RGB(18, 25, 38)
	colorConsoleText  = walk.RGB(224, 232, 241)
	colorLogBG        = walk.RGB(31, 36, 46)
	colorLogText      = walk.RGB(236, 223, 189)
	colorInputText    = walk.RGB(36, 45, 52)
	colorSubtleAccent = walk.RGB(216, 176, 103)
)

type appWindow struct {
	mw                 *walk.MainWindow
	heroSignalLabel    *walk.Label
	summaryLabel       *walk.Label
	summaryDetailLabel *walk.Label
	projectRootEdit    *walk.LineEdit
	portEdit           *walk.LineEdit
	targetHostEdit     *walk.LineEdit
	statusEdit         *walk.TextEdit
	outputEdit         *walk.TextEdit
	startBtn           *walk.PushButton
	restartBtn         *walk.PushButton
	monitorBtn         *walk.PushButton
	mcpBtn             *walk.PushButton
	logsBtn            *walk.PushButton
}

func main() {
	cfg := defaultConfig()
	ui := &appWindow{}

	window := MainWindow{
		AssignTo:        &ui.mw,
		Title:           "Feishu MCP Control Room",
		Background:      SolidColorBrush{Color: colorCanvas},
		DoubleBuffering: true,
		Font:            Font{Family: uiFontText, PointSize: 10},
		MinSize:         Size{Width: 1120, Height: 760},
		Size:            Size{Width: 1260, Height: 840},
		Layout: VBox{
			Margins: Margins{Left: 18, Top: 18, Right: 18, Bottom: 18},
			Spacing: 16,
		},
		Children: []Widget{
			GradientComposite{
				Color1:          colorHeroStart,
				Color2:          colorHeroEnd,
				Vertical:        false,
				DoubleBuffering: true,
				MinSize:         Size{Width: 0, Height: 190},
				Background:      TransparentBrush{},
				Layout:          VBox{Margins: Margins{Left: 26, Top: 24, Right: 26, Bottom: 24}, Spacing: 8},
				Children: []Widget{
					Label{
						Text:      "LOCAL BRIDGE SURFACE",
						Font:      Font{Family: uiFontText, PointSize: 9, Bold: true},
						TextColor: colorHeroAccent,
					},
					Label{
						Text:      "Bridge. Monitor. Recover.",
						Font:      Font{Family: uiFontDisplay, PointSize: 23, Bold: true},
						TextColor: colorHeroText,
					},
					Label{
						Text:      "把飞书 Bot、Codex Bridge 和 MCP 巡检收进一个更利落的桌面工作台。",
						Font:      Font{Family: uiFontText, PointSize: 10},
						TextColor: colorHeroText,
					},
					Composite{
						Background: TransparentBrush{},
						Layout:     HBox{MarginsZero: true, Spacing: 10},
						Children: []Widget{
							heroChip("启动与恢复", "拉起 Bot、等待端口、失败时直接回看日志。"),
							heroChip("巡检闭环", "进程、HTTP、.env、MCP Help 一次检查到位。"),
							signalChip(&ui.heroSignalLabel),
						},
					},
				},
			},
			Composite{
				Background: TransparentBrush{},
				Layout:     HBox{MarginsZero: true, Spacing: 16},
				Children: []Widget{
					Composite{
						Background: TransparentBrush{},
						MinSize:    Size{Width: 350, Height: 0},
						MaxSize:    Size{Width: 390, Height: 0},
						Layout:     VBox{MarginsZero: true, Spacing: 16},
						Children: []Widget{
							sectionCard(
								colorCard,
								"连接配置",
								"管理项目路径、端口和 HTTP 目标，保持常用入口都在手边。",
								Label{Text: "项目目录", Font: Font{Family: uiFontText, PointSize: 9, Bold: true}, TextColor: colorInk},
								LineEdit{AssignTo: &ui.projectRootEdit, Text: cfg.ProjectRoot, Font: Font{Family: uiFontText, PointSize: 10}, TextColor: colorInputText},
								Composite{
									Background: TransparentBrush{},
									Layout:     HBox{MarginsZero: true, Spacing: 8},
									Children: []Widget{
										PushButton{
											Text:    "浏览目录",
											MinSize: Size{Width: 112, Height: 0},
											OnClicked: func() {
												ui.browseProjectRoot()
											},
										},
										PushButton{
											Text:     "打开日志目录",
											AssignTo: &ui.logsBtn,
											MinSize:  Size{Width: 132, Height: 0},
											OnClicked: func() {
												ui.openLogsDir()
											},
										},
									},
								},
								Label{Text: "监听端口", Font: Font{Family: uiFontText, PointSize: 9, Bold: true}, TextColor: colorInk},
								Composite{
									Background: TransparentBrush{},
									Layout:     HBox{MarginsZero: true, Spacing: 8},
									Children: []Widget{
										LineEdit{
											AssignTo:  &ui.portEdit,
											Text:      strconv.Itoa(cfg.Port),
											Font:      Font{Family: uiFontText, PointSize: 10},
											TextColor: colorInputText,
											MinSize:   Size{Width: 96, Height: 0},
										},
										PushButton{
											Text:    "从 .env 同步",
											MinSize: Size{Width: 132, Height: 0},
											OnClicked: func() {
												ui.reloadPortFromEnv()
											},
										},
									},
								},
								Label{Text: "HTTP 主机", Font: Font{Family: uiFontText, PointSize: 9, Bold: true}, TextColor: colorInk},
								LineEdit{
									AssignTo:  &ui.targetHostEdit,
									Text:      cfg.TargetHost,
									Font:      Font{Family: uiFontText, PointSize: 10},
									TextColor: colorInputText,
								},
							),
							sectionCard(
								colorCard,
								"操作中枢",
								"把高频动作收成四个按钮，减少在脚本、终端和日志之间来回跳转。",
								Composite{
									Background: TransparentBrush{},
									Layout:     Grid{Columns: 2, MarginsZero: true, Spacing: 10},
									Children: []Widget{
										PushButton{
											AssignTo: &ui.startBtn,
											Text:     "启动 Bot",
											Font:     Font{Family: uiFontText, PointSize: 10, Bold: true},
											MinSize:  Size{Width: 0, Height: 42},
											OnClicked: func() {
												ui.runStart(false)
											},
										},
										PushButton{
											AssignTo: &ui.restartBtn,
											Text:     "重启 Bot",
											Font:     Font{Family: uiFontText, PointSize: 10, Bold: true},
											MinSize:  Size{Width: 0, Height: 42},
											OnClicked: func() {
												ui.runStart(true)
											},
										},
										PushButton{
											AssignTo: &ui.monitorBtn,
											Text:     "执行巡检",
											MinSize:  Size{Width: 0, Height: 40},
											OnClicked: func() {
												ui.runMonitor(false)
											},
										},
										PushButton{
											AssignTo: &ui.mcpBtn,
											Text:     "深度巡检",
											MinSize:  Size{Width: 0, Height: 40},
											OnClicked: func() {
												ui.runMonitor(true)
											},
										},
									},
								},
								Label{
									Text:      "“深度巡检”会额外执行 MCP `mcp --help` 检查，适合排查本地运行时问题。",
									Font:      Font{Family: uiFontText, PointSize: 9},
									TextColor: colorMuted,
								},
							),
							sectionCard(
								colorCardAlt,
								"运行摘要",
								"这里会跟随启动与巡检结果变化，帮助你快速判断当前系统状态。",
								Label{
									AssignTo:  &ui.summaryLabel,
									Text:      "等待首次检查",
									Font:      Font{Family: uiFontDisplay, PointSize: 16, Bold: true},
									TextColor: colorSignalIdle,
								},
								Label{
									AssignTo:  &ui.summaryDetailLabel,
									Text:      "点击左侧按钮开始，让工作台先建立一条完整健康信号。",
									Font:      Font{Family: uiFontText, PointSize: 10},
									TextColor: colorMuted,
								},
							),
						},
					},
					Composite{
						Background:    TransparentBrush{},
						StretchFactor: 1,
						Layout:        VBox{MarginsZero: true, Spacing: 16},
						Children: []Widget{
							consoleCard(
								colorCardAlt,
								"状态面板",
								"Monitor 输出会集中展示进程、端口、HTTP、.env 与 MCP 健康度。",
								&ui.statusEdit,
								colorConsoleBG,
								colorConsoleText,
							),
							consoleCard(
								colorCardAlt,
								"执行日志",
								"启动与重启的原始输出留在这里，适合快速回看失败上下文。",
								&ui.outputEdit,
								colorLogBG,
								colorLogText,
							),
						},
					},
				},
			},
		},
	}

	if err := window.Create(); err != nil {
		panic(err)
	}

	ui.bootstrapSurface()
	ui.mw.Run()
}

func heroChip(title string, body string) Widget {
	return Composite{
		Background: SolidColorBrush{Color: colorChip},
		Border:     true,
		MinSize:    Size{Width: 190, Height: 0},
		Layout:     VBox{Margins: Margins{Left: 14, Top: 11, Right: 14, Bottom: 11}, Spacing: 2},
		Children: []Widget{
			Label{
				Text:      title,
				Font:      Font{Family: uiFontText, PointSize: 9, Bold: true},
				TextColor: colorInk,
			},
			Label{
				Text:      body,
				Font:      Font{Family: uiFontText, PointSize: 9},
				TextColor: colorMuted,
			},
		},
	}
}

func signalChip(assignTo **walk.Label) Widget {
	return Composite{
		Background: SolidColorBrush{Color: walk.RGB(247, 236, 214)},
		Border:     true,
		MinSize:    Size{Width: 210, Height: 0},
		Layout:     VBox{Margins: Margins{Left: 14, Top: 11, Right: 14, Bottom: 11}, Spacing: 2},
		Children: []Widget{
			Label{
				Text:      "实时信号",
				Font:      Font{Family: uiFontText, PointSize: 9, Bold: true},
				TextColor: colorInk,
			},
			Label{
				AssignTo:  assignTo,
				Text:      "STANDBY / 待命",
				Font:      Font{Family: uiFontDisplay, PointSize: 13, Bold: true},
				TextColor: colorSignalIdle,
			},
		},
	}
}

func sectionCard(background walk.Color, title string, body string, children ...Widget) Widget {
	items := []Widget{
		Label{
			Text:      title,
			Font:      Font{Family: uiFontText, PointSize: 11, Bold: true},
			TextColor: colorInk,
		},
		Label{
			Text:      body,
			Font:      Font{Family: uiFontText, PointSize: 9},
			TextColor: colorMuted,
		},
	}
	items = append(items, children...)

	return Composite{
		Background: SolidColorBrush{Color: background},
		Border:     true,
		Layout:     VBox{Margins: Margins{Left: 18, Top: 16, Right: 18, Bottom: 16}, Spacing: 10},
		Children:   items,
	}
}

func consoleCard(background walk.Color, title string, body string, assignTo **walk.TextEdit, editorBackground walk.Color, editorText walk.Color) Widget {
	return Composite{
		Background:    SolidColorBrush{Color: background},
		Border:        true,
		StretchFactor: 1,
		Layout:        VBox{Margins: Margins{Left: 18, Top: 16, Right: 18, Bottom: 16}, Spacing: 10},
		Children: []Widget{
			Label{
				Text:      title,
				Font:      Font{Family: uiFontText, PointSize: 11, Bold: true},
				TextColor: colorInk,
			},
			Label{
				Text:      body,
				Font:      Font{Family: uiFontText, PointSize: 9},
				TextColor: colorMuted,
			},
			TextEdit{
				AssignTo:      assignTo,
				ReadOnly:      true,
				VScroll:       true,
				HScroll:       true,
				StretchFactor: 1,
				MinSize:       Size{Width: 0, Height: 250},
				Font:          Font{Family: uiFontMono, PointSize: 10},
				Background:    SolidColorBrush{Color: editorBackground},
				TextColor:     editorText,
			},
		},
	}
}

func (ui *appWindow) bootstrapSurface() {
	ui.setSurfaceState(
		"STANDBY / 待命",
		"等待首次检查",
		"点击“启动 Bot”或“执行巡检”开始，工作台会在这里持续反馈当前运行态。",
		colorSignalIdle,
	)

	ui.statusEdit.SetText(
		"等待首次巡检...\r\n\r\n" +
			"这块会显示：\r\n" +
			"- Bot 进程状态\r\n" +
			"- 3000 端口监听\r\n" +
			"- HTTP 健康检查\r\n" +
			"- .env 与 MCP 环境校验\r\n",
	)

	ui.outputEdit.SetText(
		"控制台已就绪。\r\n\r\n" +
			"启动、重启与巡检的完整输出会显示在这里，适合直接回看失败上下文。\r\n",
	)
}

func (ui *appWindow) setSurfaceState(signal string, headline string, detail string, color walk.Color) {
	if ui.heroSignalLabel != nil {
		ui.heroSignalLabel.SetText(signal)
		ui.heroSignalLabel.SetTextColor(color)
	}
	if ui.summaryLabel != nil {
		ui.summaryLabel.SetText(headline)
		ui.summaryLabel.SetTextColor(color)
	}
	if ui.summaryDetailLabel != nil {
		ui.summaryDetailLabel.SetText(detail)
		ui.summaryDetailLabel.SetTextColor(colorMuted)
	}
}

func (ui *appWindow) browseProjectRoot() {
	dialog := new(walk.FileDialog)
	dialog.Title = "选择 Feishu Bot 项目目录"
	dialog.InitialDirPath = ui.projectRootEdit.Text()
	if ok, err := dialog.ShowBrowseFolder(ui.mw); err != nil {
		walk.MsgBox(ui.mw, "选择目录失败", err.Error(), walk.MsgBoxIconError)
		return
	} else if ok {
		ui.projectRootEdit.SetText(dialog.FilePath)
		ui.reloadPortFromEnv()
	}
}

func (ui *appWindow) reloadPortFromEnv() {
	projectRoot := strings.TrimSpace(ui.projectRootEdit.Text())
	envMap, err := readDotEnv(projectRoot + `\.env`)
	if err != nil {
		walk.MsgBox(ui.mw, "读取 .env 失败", err.Error(), walk.MsgBoxIconWarning)
		return
	}
	if rawPort := strings.TrimSpace(envMap["PORT"]); rawPort != "" {
		ui.portEdit.SetText(rawPort)
	}
}

func (ui *appWindow) openLogsDir() {
	projectRoot := strings.TrimSpace(ui.projectRootEdit.Text())
	logDir := projectRoot + `\logs`
	cmd := exec.Command("explorer.exe", logDir)
	if err := cmd.Start(); err != nil {
		walk.MsgBox(ui.mw, "打开日志目录失败", err.Error(), walk.MsgBoxIconError)
	}
}

func (ui *appWindow) runStart(restart bool) {
	cfg, err := ui.currentConfig()
	if err != nil {
		walk.MsgBox(ui.mw, "配置错误", err.Error(), walk.MsgBoxIconWarning)
		return
	}

	ui.setBusy(true)
	ui.setSurfaceState(
		"STARTING / 启动中",
		"正在拉起 Feishu Bot",
		fmt.Sprintf("等待端口 %d 与 HTTP 响应就绪，过程中会把原始输出写入执行日志。", cfg.Port),
		colorSignalBusy,
	)
	ui.appendOutputLine(fmt.Sprintf("[%s] %s", time.Now().Format("15:04:05"), pick(restart, "开始执行重启", "开始执行启动")))

	go func() {
		report, runErr := StartBot(cfg, restart)
		ui.mw.Synchronize(func() {
			ui.setBusy(false)
			if report.Monitor.Output != "" {
				ui.statusEdit.SetText(report.Monitor.Output)
			}
			if report.Output != "" {
				ui.outputEdit.SetText(report.Output)
			}
			if runErr != nil {
				ui.setSurfaceState("CHECK / 需处理", "启动失败", runErr.Error(), colorSignalAlert)
				walk.MsgBox(ui.mw, "启动失败", runErr.Error(), walk.MsgBoxIconError)
				return
			}

			if report.Ready {
				ui.setSurfaceState("READY / 已就绪", "Bot 与巡检均已通过", report.Summary, colorSignalReady)
			} else {
				ui.setSurfaceState("CHECK / 需处理", "启动完成但仍未就绪", report.Summary, colorSignalAlert)
			}
		})
	}()
}

func (ui *appWindow) runMonitor(runMcpHelp bool) {
	cfg, err := ui.currentConfig()
	if err != nil {
		walk.MsgBox(ui.mw, "配置错误", err.Error(), walk.MsgBoxIconWarning)
		return
	}

	ui.setBusy(true)
	ui.setSurfaceState(
		"SCAN / 巡检中",
		"正在收集运行信号",
		"会同时检查进程、端口、HTTP、环境变量和可选的 MCP Help。", colorSignalBusy,
	)
	ui.appendOutputLine(fmt.Sprintf("[%s] 开始执行巡检", time.Now().Format("15:04:05")))

	go func() {
		report, runErr := RunMonitor(cfg, runMcpHelp)
		ui.mw.Synchronize(func() {
			ui.setBusy(false)
			if report.Output != "" {
				ui.statusEdit.SetText(report.Output)
				ui.outputEdit.SetText(report.Output)
			}
			if runErr != nil {
				ui.setSurfaceState("CHECK / 需处理", "巡检失败", runErr.Error(), colorSignalAlert)
				walk.MsgBox(ui.mw, "巡检失败", runErr.Error(), walk.MsgBoxIconError)
				return
			}

			if report.Ready {
				ui.setSurfaceState("READY / 已就绪", "巡检通过", report.Summary, colorSignalReady)
			} else {
				ui.setSurfaceState("CHECK / 需处理", "巡检发现未就绪项", report.Summary, colorSignalAlert)
			}
		})
	}()
}

func (ui *appWindow) currentConfig() (AppConfig, error) {
	projectRoot := strings.TrimSpace(ui.projectRootEdit.Text())
	if projectRoot == "" {
		return AppConfig{}, fmt.Errorf("项目目录不能为空")
	}

	port, err := strconv.Atoi(strings.TrimSpace(ui.portEdit.Text()))
	if err != nil || port <= 0 {
		return AppConfig{}, fmt.Errorf("端口必须是正整数")
	}

	targetHost := strings.TrimSpace(ui.targetHostEdit.Text())
	if targetHost == "" {
		targetHost = defaultTargetHost
	}

	return AppConfig{
		ProjectRoot:    projectRoot,
		Port:           port,
		TargetHost:     targetHost,
		StartupTimeout: defaultStartupTimeout,
	}, nil
}

func (ui *appWindow) setBusy(busy bool) {
	ui.startBtn.SetEnabled(!busy)
	ui.restartBtn.SetEnabled(!busy)
	ui.monitorBtn.SetEnabled(!busy)
	ui.mcpBtn.SetEnabled(!busy)
	ui.logsBtn.SetEnabled(!busy)
}

func (ui *appWindow) appendOutputLine(line string) {
	current := ui.outputEdit.Text()
	if current == "" {
		ui.outputEdit.SetText(line)
		return
	}
	ui.outputEdit.SetText(current + "\r\n" + line)
}
