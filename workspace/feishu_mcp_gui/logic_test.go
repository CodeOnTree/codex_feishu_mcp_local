package main

import (
	"strings"
	"testing"
)

func TestDecodeProcessJSONHandlesSingleObject(t *testing.T) {
	processes, err := decodeProcessJSON(`{"ProcessId":123,"Name":"cmd.exe","CommandLine":"npm.cmd run dev"}`)
	if err != nil {
		t.Fatalf("decodeProcessJSON(single) error = %v", err)
	}
	if len(processes) != 1 || processes[0].ProcessID != 123 {
		t.Fatalf("decodeProcessJSON(single) = %#v", processes)
	}
}

func TestDecodeProcessJSONHandlesArray(t *testing.T) {
	processes, err := decodeProcessJSON(`[{"ProcessId":1,"Name":"cmd.exe","CommandLine":"a"},{"ProcessId":2,"Name":"node.exe","CommandLine":"b"}]`)
	if err != nil {
		t.Fatalf("decodeProcessJSON(array) error = %v", err)
	}
	if len(processes) != 2 {
		t.Fatalf("decodeProcessJSON(array) len = %d", len(processes))
	}
}

func TestEnvBool(t *testing.T) {
	for _, input := range []string{"1", "true", "TRUE", "Yes", "on"} {
		if !envBool(input) {
			t.Fatalf("envBool(%q) = false, want true", input)
		}
	}
	if envBool("false") {
		t.Fatal(`envBool("false") = true, want false`)
	}
}

func TestFirstNonEmptyLine(t *testing.T) {
	got := firstNonEmptyLine("\r\n\r\nhello\r\nworld")
	if got != "hello" {
		t.Fatalf("firstNonEmptyLine() = %q, want hello", got)
	}
}

func TestBuildStartScriptContent(t *testing.T) {
	script := buildStartScriptContent(`D:\nodejs\npm.cmd`)
	if !strings.Contains(script, `"D:\nodejs\npm.cmd" run dev`) {
		t.Fatalf("script missing expected npm invocation: %q", script)
	}
	if strings.Contains(script, `\"D:\nodejs\npm.cmd\"`) {
		t.Fatalf("script should not contain escaped-quote npm path: %q", script)
	}
}
