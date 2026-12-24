//go:build windows

package relay

import (
	"os/exec"
	"strconv"
	"syscall"
)

// setGroup は子を別のプロセスグループで起動し、窓を出さない。
func setGroup(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: syscall.CREATE_NEW_PROCESS_GROUP, HideWindow: true}
}

// terminateGroup は孫まで止める（Windows にはグループへの合図が無いので taskkill の /T）。
func terminateGroup(cmd *exec.Cmd) {
	_ = exec.Command("taskkill", "/T", "/F", "/PID", strconv.Itoa(cmd.Process.Pid)).Run()
}

func killGroup(cmd *exec.Cmd) { _ = cmd.Process.Kill() }
