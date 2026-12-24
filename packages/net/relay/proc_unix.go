//go:build !windows

package relay

import (
	"os/exec"
	"syscall"
)

// setGroup は子を自分のプロセスグループに入れる（ssh・gcloud が起こす孫までまとめて止めるため）。
func setGroup(cmd *exec.Cmd) { cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true} }

func terminateGroup(cmd *exec.Cmd) { _ = syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM) }

func killGroup(cmd *exec.Cmd) { _ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
