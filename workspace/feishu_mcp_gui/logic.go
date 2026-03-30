package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	defaultPort           = 3000
	defaultTargetHost     = "127.0.0.1"
	defaultStartupTimeout = 25 * time.Second
	defaultNodeExe        = `node`
	defaultNpmCmd         = `npm.cmd`
	createNoWindowFlag    = 0x08000000
)

type AppConfig struct {
	ProjectRoot    string
	Port           int
	TargetHost     string
	StartupTimeout time.Duration
}

type ProcessInfo struct {
	ProcessID   int    `json:"ProcessId"`
	Name        string `json:"Name"`
	CommandLine string `json:"CommandLine"`
}

type StatusItem struct {
	Name   string
	Result string
	Detail string
}

type MonitorReport struct {
	Items   []StatusItem
	Output  string
	Summary string
	Ready   bool
}

type StartReport struct {
	Output  string
	Ready   bool
	Summary string
	Monitor MonitorReport
}

func defaultConfig() AppConfig {
	projectRoot := detectDefaultProjectRoot()
	cfg := AppConfig{
		ProjectRoot:    projectRoot,
		Port:           defaultPort,
		TargetHost:     defaultTargetHost,
		StartupTimeout: defaultStartupTimeout,
	}

	envMap, err := readDotEnv(filepath.Join(cfg.ProjectRoot, ".env"))
	if err == nil {
		if rawPort := strings.TrimSpace(envMap["PORT"]); rawPort != "" {
			if port, convErr := strconv.Atoi(rawPort); convErr == nil && port > 0 {
				cfg.Port = port
			}
		}
	}

	return cfg
}

func detectDefaultProjectRoot() string {
	exePath, err := os.Executable()
	if err == nil {
		guiDir := filepath.Dir(exePath)
		candidate := filepath.Clean(filepath.Join(guiDir, "..", "feishu_mcp_bot"))
		if fileExists(filepath.Join(candidate, "package.json")) {
			return candidate
		}
	}

	cwd, err := os.Getwd()
	if err == nil {
		candidate := filepath.Clean(filepath.Join(cwd, "..", "feishu_mcp_bot"))
		if fileExists(filepath.Join(candidate, "package.json")) {
			return candidate
		}
	}

	return filepath.Clean(filepath.Join(".", "..", "feishu_mcp_bot"))
}

func StartBot(cfg AppConfig, restart bool) (StartReport, error) {
	var lines []string
	appendHeader(&lines, "Feishu Bot Starter", cfg.ProjectRoot)

	if err := validateProjectRoot(cfg.ProjectRoot); err != nil {
		return StartReport{}, err
	}

	existing, err := findBotProcessesForStart(cfg.ProjectRoot)
	if err != nil {
		return StartReport{}, err
	}

	if restart && len(existing) > 0 {
		lines = append(lines, "Restart requested. Stopping existing processes...")
		for _, proc := range existing {
			if killErr := killProcess(proc.ProcessID); killErr != nil {
				lines = append(lines, fmt.Sprintf("Failed to stop PID %d: %v", proc.ProcessID, killErr))
			}
		}
		time.Sleep(1 * time.Second)
		existing, err = findBotProcessesForStart(cfg.ProjectRoot)
		if err != nil {
			return StartReport{}, err
		}
	}

	if len(existing) > 0 {
		lines = append(lines, "Bot is already running. PID: "+joinProcessIDs(existing))
	} else {
		startedPID, startErr := startBotProcess(cfg.ProjectRoot)
		if startErr != nil {
			return StartReport{}, startErr
		}
		lines = append(lines, fmt.Sprintf("Started bot process. PID: %d", startedPID))
	}

	ready := waitForLocalPort(cfg.Port, cfg.StartupTimeout)
	if ready {
		lines = append(lines, fmt.Sprintf("Port %d is listening.", cfg.Port))
	} else {
		lines = append(lines, fmt.Sprintf("Port %d did not become ready within %ds.", cfg.Port, int(cfg.StartupTimeout.Seconds())))

		outLog := filepath.Join(cfg.ProjectRoot, "logs", "bot.out.log")
		errLog := filepath.Join(cfg.ProjectRoot, "logs", "bot.err.log")

		if tail, tailErr := readTail(outLog, 80); tailErr == nil && strings.TrimSpace(tail) != "" {
			lines = append(lines, "--- bot.out.log (tail) ---", tail)
		}
		if tail, tailErr := readTail(errLog, 80); tailErr == nil && strings.TrimSpace(tail) != "" {
			lines = append(lines, "--- bot.err.log (tail) ---", tail)
		}
	}

	lines = append(lines, "", "Running monitor checks...")
	monitor, err := RunMonitor(cfg, true)
	if err != nil {
		lines = append(lines, "Monitor failed: "+err.Error())
		return StartReport{
			Output:  strings.Join(lines, "\r\n"),
			Ready:   false,
			Summary: "Summary: NOT READY (monitor failed).",
		}, err
	}

	lines = append(lines, monitor.Output)

	return StartReport{
		Output:  strings.Join(lines, "\r\n"),
		Ready:   monitor.Ready,
		Summary: monitor.Summary,
		Monitor: monitor,
	}, nil
}

func RunMonitor(cfg AppConfig, runMcpHelpCheck bool) (MonitorReport, error) {
	var lines []string
	var items []StatusItem

	appendHeader(&lines, "Feishu Bot Monitor", cfg.ProjectRoot)

	envFile := filepath.Join(cfg.ProjectRoot, ".env")
	envMap, err := readDotEnv(envFile)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return MonitorReport{}, err
	}

	processes, err := findBotProcessesForMonitor()
	if err != nil {
		return MonitorReport{}, err
	}
	hasBotProc := len(processes) > 0
	items = append(items, makeStatusItem("BotProcess", boolText(hasBotProc), fmt.Sprintf("count=%d", len(processes))))
	lines = append(lines, formatStatus(items[len(items)-1]))
	if hasBotProc {
		lines = append(lines, "  PID: "+joinProcessIDs(processes))
	}

	portLine, portOk, err := portListeningLine(cfg.Port)
	if err != nil {
		return MonitorReport{}, err
	}
	items = append(items, makeStatusItem("PortListening", boolText(portOk), fmt.Sprintf("port=%d", cfg.Port)))
	lines = append(lines, formatStatus(items[len(items)-1]))
	if portOk {
		lines = append(lines, "  "+portLine)
	}

	targetURL := fmt.Sprintf("http://%s:%d/", cfg.TargetHost, cfg.Port)
	httpOk, httpDetail := httpCheck(targetURL)
	items = append(items, makeStatusItem("HttpCheck", boolText(httpOk), httpDetail))
	lines = append(lines, formatStatus(items[len(items)-1]))

	hasEnv := fileExists(envFile)
	items = append(items, makeStatusItem(".envFile", boolText(hasEnv), envFile))
	lines = append(lines, formatStatus(items[len(items)-1]))

	requiredKeys := []string{"APP_ID", "APP_SECRET", "LARK_DOMAIN", "OPENAI_MODEL", "OPENAI_BASE_URL", "LARK_MCP_NODE_PATH", "LARK_MCP_LOCAL_CLI"}
	for _, key := range requiredKeys {
		ok := strings.TrimSpace(envMap[key]) != ""
		items = append(items, makeStatusItem("env:"+key, boolText(ok), pick(ok, "set", "missing")))
		lines = append(lines, formatStatus(items[len(items)-1]))
	}

	localExecEnabled := envBool(envMap["LOCAL_EXEC_ENABLED"])
	items = append(items, makeStatusItem("local-exec", pick(localExecEnabled, "ON", "OFF"), "set LOCAL_EXEC_ENABLED=true to enable /exec and /ps"))
	lines = append(lines, formatStatus(items[len(items)-1]))

	codexBridgeEnabled := envBool(envMap["CODEX_BRIDGE_ENABLED"])
	items = append(items, makeStatusItem("codex-bridge", pick(codexBridgeEnabled, "ON", "OFF"), "set CODEX_BRIDGE_ENABLED=true to enable /codex"))
	lines = append(lines, formatStatus(items[len(items)-1]))
	if codexBridgeEnabled {
		autoExecEnabled := envBool(envMap["CODEX_BRIDGE_AUTO_EXEC"])
		items = append(items, makeStatusItem("codex-auto-exec", pick(autoExecEnabled, "ON", "OFF"), "auto run EXECUTE_* directives from /codex"))
		lines = append(lines, formatStatus(items[len(items)-1]))

		bridgeKeys := []string{"CODEX_HOME", "CODEX_BRIDGE_BASE_URL", "CODEX_BRIDGE_MODEL", "CODEX_BRIDGE_MAX_CONTEXT_TOKENS"}
		for _, key := range bridgeKeys {
			ok := strings.TrimSpace(envMap[key]) != ""
			items = append(items, makeStatusItem("env:"+key, boolText(ok), pick(ok, "set", "missing")))
			lines = append(lines, formatStatus(items[len(items)-1]))
		}
	}

	openAICtxSet := strings.TrimSpace(envMap["OPENAI_MAX_CONTEXT_TOKENS"]) != ""
	items = append(items, makeStatusItem("env:OPENAI_MAX_CTX", boolText(openAICtxSet), pick(openAICtxSet, "set", "missing")))
	lines = append(lines, formatStatus(items[len(items)-1]))

	openAISet := strings.TrimSpace(envMap["OPENAI_API_KEY"]) != ""
	items = append(items, makeStatusItem("env:OPENAI_API_KEY", boolText(openAISet), pick(openAISet, "set", "missing (bot cannot answer model queries)")))
	lines = append(lines, formatStatus(items[len(items)-1]))

	authStorePath := strings.TrimSpace(envMap["LARK_AUTH_STATE_FILE"])
	if authStorePath != "" {
		authStoreExists := fileExists(authStorePath)
		items = append(items, makeStatusItem("auth-store-file", pick(authStoreExists, "OK", "INFO"), authStorePath))
		lines = append(lines, formatStatus(items[len(items)-1]))
	}

	nodePath, npmPath := resolveNodeAndNpmPaths(cfg.ProjectRoot)
	cliPath := strings.TrimSpace(envMap["LARK_MCP_LOCAL_CLI"])
	nodeExists := fileExists(nodePath)
	cliExists := fileExists(cliPath)

	items = append(items, makeStatusItem("McpNodePath", boolText(nodeExists), nodePath))
	lines = append(lines, formatStatus(items[len(items)-1]))
	items = append(items, makeStatusItem("McpCliPath", boolText(cliExists), cliPath))
	lines = append(lines, formatStatus(items[len(items)-1]))
	items = append(items, makeStatusItem("NpmCmdPath", boolText(fileExists(npmPath)), npmPath))
	lines = append(lines, formatStatus(items[len(items)-1]))

	if runMcpHelpCheck && nodeExists && cliExists {
		ok, detail, firstLine := runMCPHelp(nodePath, cliPath)
		items = append(items, makeStatusItem("McpHelpCheck", boolText(ok), detail))
		lines = append(lines, formatStatus(items[len(items)-1]))
		if firstLine != "" {
			lines = append(lines, "  "+firstLine)
		}
	}

	lines = append(lines, "")
	ready := hasBotProc && portOk && httpOk && nodeExists && cliExists && openAISet
	summary := "Summary: NOT READY (see FAIL/missing items above)."
	if ready {
		summary = "Summary: READY (can chat in Feishu after platform-side bot permissions/subscriptions are configured)."
	}
	lines = append(lines, summary)

	return MonitorReport{
		Items:   items,
		Output:  strings.Join(lines, "\r\n"),
		Summary: summary,
		Ready:   ready,
	}, nil
}

func validateProjectRoot(projectRoot string) error {
	if !fileExists(projectRoot) {
		return fmt.Errorf("project root not found: %s", projectRoot)
	}
	if !fileExists(filepath.Join(projectRoot, "package.json")) {
		return fmt.Errorf("package.json not found under: %s", projectRoot)
	}
	return nil
}

func appendHeader(lines *[]string, title string, projectRoot string) {
	*lines = append(*lines,
		"==== "+title+" ====",
		"ProjectRoot: "+projectRoot,
		"Time: "+time.Now().Format("2006-01-02 15:04:05"),
		"",
	)
}

func readDotEnv(path string) (map[string]string, error) {
	values := map[string]string{}
	data, err := os.ReadFile(path)
	if err != nil {
		return values, err
	}

	content := strings.ReplaceAll(string(data), "\r\n", "\n")
	lines := strings.Split(content, "\n")
	for _, rawLine := range lines {
		line := strings.TrimSpace(strings.TrimPrefix(rawLine, "\uFEFF"))
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}

		sep := strings.Index(line, "=")
		if sep < 1 {
			continue
		}

		key := strings.TrimSpace(line[:sep])
		value := strings.TrimSpace(line[sep+1:])
		values[key] = strings.Trim(value, `"'`)
	}

	return values, nil
}

func envBool(raw string) bool {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "1", "true", "yes", "on":
		return true
	default:
		return false
	}
}

func makeStatusItem(name string, result string, detail string) StatusItem {
	return StatusItem{Name: name, Result: result, Detail: detail}
}

func formatStatus(item StatusItem) string {
	return fmt.Sprintf("%-22s %-8s %s", item.Name, item.Result, item.Detail)
}

func boolText(ok bool) string {
	if ok {
		return "OK"
	}
	return "FAIL"
}

func pick(ok bool, yes string, no string) string {
	if ok {
		return yes
	}
	return no
}

func resolveNodeAndNpmPaths(projectRoot string) (string, string) {
	nodePath := defaultNodeExe
	npmPath := defaultNpmCmd

	envMap, err := readDotEnv(filepath.Join(projectRoot, ".env"))
	if err != nil {
		return nodePath, npmPath
	}

	if configuredNode := strings.TrimSpace(envMap["LARK_MCP_NODE_PATH"]); configuredNode != "" {
		nodePath = resolvePathLike(projectRoot, configuredNode)
		if filepath.Base(nodePath) == "node.exe" || strings.EqualFold(filepath.Base(nodePath), "node") {
			npmPath = filepath.Join(filepath.Dir(nodePath), "npm.cmd")
		}
	}

	return nodePath, npmPath
}

func resolvePathLike(baseDir string, value string) string {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return ""
	}
	if filepath.IsAbs(trimmed) {
		return trimmed
	}
	if strings.Contains(trimmed, `\`) || strings.Contains(trimmed, `/`) {
		return filepath.Clean(filepath.Join(baseDir, trimmed))
	}
	return trimmed
}

func findBotProcessesForStart(projectRoot string) ([]ProcessInfo, error) {
	script := fmt.Sprintf(`$root=[regex]::Escape(%s); $items=@(Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'node|cmd' -and $_.CommandLine -match 'ts-node src/app.ts|npm\.cmd run dev|feishu_mcp_bot' -and $_.CommandLine -match $root } | Select-Object ProcessId, Name, CommandLine); $items | ConvertTo-Json -Compress`, psQuote(projectRoot))
	return runProcessQuery(script)
}

func findBotProcessesForMonitor() ([]ProcessInfo, error) {
	script := `$items=@(Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'node|cmd' -and $_.CommandLine -match 'ts-node src/app.ts|npm\.cmd run dev|feishu_mcp_bot' } | Select-Object ProcessId, Name, CommandLine); $items | ConvertTo-Json -Compress`
	return runProcessQuery(script)
}

func runProcessQuery(script string) ([]ProcessInfo, error) {
	out, err := runPowerShell(script)
	if err != nil {
		return nil, err
	}
	return decodeProcessJSON(string(out))
}

func decodeProcessJSON(raw string) ([]ProcessInfo, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || trimmed == "null" {
		return nil, nil
	}

	if strings.HasPrefix(trimmed, "[") {
		var items []ProcessInfo
		if err := json.Unmarshal([]byte(trimmed), &items); err != nil {
			return nil, err
		}
		return items, nil
	}

	var item ProcessInfo
	if err := json.Unmarshal([]byte(trimmed), &item); err != nil {
		return nil, err
	}
	return []ProcessInfo{item}, nil
}

func runPowerShell(script string) ([]byte, error) {
	cmd := exec.Command("powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	output, err := cmd.CombinedOutput()
	if err != nil {
		return nil, fmt.Errorf("powershell command failed: %w: %s", err, strings.TrimSpace(string(output)))
	}
	return output, nil
}

func psQuote(value string) string {
	return "'" + strings.ReplaceAll(value, "'", "''") + "'"
}

func joinProcessIDs(processes []ProcessInfo) string {
	parts := make([]string, 0, len(processes))
	for _, proc := range processes {
		parts = append(parts, strconv.Itoa(proc.ProcessID))
	}
	return strings.Join(parts, ",")
}

func killProcess(pid int) error {
	process, err := os.FindProcess(pid)
	if err != nil {
		return err
	}
	return process.Kill()
}

func startBotProcess(projectRoot string) (int, error) {
	logDir := filepath.Join(projectRoot, "logs")
	if err := os.MkdirAll(logDir, 0o755); err != nil {
		return 0, err
	}

	outFile, err := os.OpenFile(filepath.Join(logDir, "bot.out.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return 0, err
	}
	defer outFile.Close()

	errFile, err := os.OpenFile(filepath.Join(logDir, "bot.err.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return 0, err
	}
	defer errFile.Close()

	_, npmPath := resolveNodeAndNpmPaths(projectRoot)
	if !pathOrCommandExists(npmPath) {
		return 0, fmt.Errorf("npm.cmd not found: %s", npmPath)
	}

	sessionLine := fmt.Sprintf("\r\n========== start session: %s ==========\r\n", time.Now().Format("2006-01-02 15:04:05"))
	if _, err := outFile.WriteString(sessionLine); err != nil {
		return 0, err
	}
	if _, err := errFile.WriteString(sessionLine); err != nil {
		return 0, err
	}

	startScript := filepath.Join(logDir, "start-bot.cmd")
	scriptContent := buildStartScriptContent(npmPath)
	if err := os.WriteFile(startScript, []byte(scriptContent), 0o644); err != nil {
		return 0, err
	}

	cmd := exec.Command("cmd.exe", "/D", "/C", startScript)
	cmd.Dir = projectRoot
	cmd.Stdout = outFile
	cmd.Stderr = errFile
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: syscall.CREATE_NEW_PROCESS_GROUP | createNoWindowFlag,
	}

	if err := cmd.Start(); err != nil {
		return 0, err
	}
	return cmd.Process.Pid, nil
}

func waitForLocalPort(port int, timeout time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		_, ok, err := portListeningLine(port)
		if err == nil && ok {
			return true
		}
		time.Sleep(1 * time.Second)
	}
	return false
}

func portListeningLine(port int) (string, bool, error) {
	cmd := exec.Command("netstat", "-ano")
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	output, err := cmd.CombinedOutput()
	if err != nil {
		return "", false, fmt.Errorf("netstat failed: %w: %s", err, strings.TrimSpace(string(output)))
	}

	pattern := regexp.MustCompile(fmt.Sprintf(`:%d\s+.*LISTENING`, port))
	for _, line := range strings.Split(strings.ReplaceAll(string(output), "\r\n", "\n"), "\n") {
		trimmed := strings.TrimSpace(line)
		if pattern.MatchString(trimmed) {
			return trimmed, true, nil
		}
	}
	return "", false, nil
}

func httpCheck(targetURL string) (bool, string) {
	client := &http.Client{Timeout: 5 * time.Second}
	resp, err := client.Get(targetURL)
	if err != nil {
		return false, err.Error()
	}
	defer resp.Body.Close()

	ok := resp.StatusCode >= 200 && resp.StatusCode < 500
	return ok, fmt.Sprintf("status=%d", resp.StatusCode)
}

func runMCPHelp(nodePath string, cliPath string) (bool, string, string) {
	cmd := exec.Command(nodePath, cliPath, "mcp", "--help")
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	output, err := cmd.CombinedOutput()
	firstLine := firstNonEmptyLine(string(output))
	if err != nil {
		exitCode := 1
		if cmd.ProcessState != nil {
			exitCode = cmd.ProcessState.ExitCode()
		}
		return false, fmt.Sprintf("exit=%d", exitCode), firstLine
	}
	exitCode := 0
	if cmd.ProcessState != nil {
		exitCode = cmd.ProcessState.ExitCode()
	}
	return exitCode == 0, fmt.Sprintf("exit=%d", exitCode), firstLine
}

func firstNonEmptyLine(text string) string {
	for _, line := range strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed != "" {
			return trimmed
		}
	}
	return ""
}

func readTail(path string, lineCount int) (string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}

	text := strings.ReplaceAll(string(data), "\r\n", "\n")
	lines := strings.Split(text, "\n")
	if len(lines) > lineCount {
		lines = lines[len(lines)-lineCount:]
	}
	return strings.TrimRight(strings.Join(lines, "\r\n"), "\r\n"), nil
}

func fileExists(path string) bool {
	if path == "" {
		return false
	}
	_, err := os.Stat(path)
	return err == nil
}

func pathOrCommandExists(value string) bool {
	if value == "" {
		return false
	}
	if fileExists(value) {
		return true
	}
	_, err := exec.LookPath(value)
	return err == nil
}

func buildStartScriptContent(npmPath string) string {
	return fmt.Sprintf(
		"@echo off\r\nsetlocal\r\nset \"PATH=%s;%%PATH%%\"\r\n\"%s\" run dev\r\n",
		filepath.Dir(npmPath),
		npmPath,
	)
}
