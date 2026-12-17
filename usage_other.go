//go:build !linux && !darwin

package main

// Unsupported counters are omitted from the UI rather than reported as zero.
func (v *usageSnapshot) resources(_ string) {}
