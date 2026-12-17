//go:build linux || darwin

package main

import (
	"os"
	"runtime"
	"strconv"
	"strings"
	"syscall"
)

func (v *usageSnapshot) resources(dir string) {
	var usage syscall.Rusage
	if syscall.Getrusage(syscall.RUSAGE_SELF, &usage) == nil {
		ms := (usage.Utime.Nano() + usage.Stime.Nano()) / 1e6
		v.CPUMs = &ms
	}
	var disk syscall.Statfs_t
	if syscall.Statfs(dir, &disk) == nil {
		free := int64(disk.Bavail) * int64(disk.Bsize)
		v.AvailableBytes = &free
	}
	if runtime.GOOS != "linux" {
		return
	}
	raw, err := os.ReadFile("/proc/self/statm")
	if fields := strings.Fields(string(raw)); err == nil && len(fields) >= 2 {
		if pages, err := strconv.ParseInt(fields[1], 10, 64); err == nil && pages > 0 {
			v.MemoryKind = "rss"
			v.MemoryBytes = pages * int64(os.Getpagesize())
		}
	}
}
