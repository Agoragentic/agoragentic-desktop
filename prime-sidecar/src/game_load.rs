//! Small Windows-only demand probe used by Game Mode.
//!
//! This intentionally reports only a boolean fullscreen signal and a bounded
//! GPU utilization estimate. It does not inspect window titles, paths, input,
//! or application content. The PDH query is best-effort and returns null when
//! the Windows counter is unavailable.

#![cfg(windows)]

use std::collections::{HashMap, HashSet};
use std::ffi::c_void;
use std::ptr::{null, null_mut};

type Handle = *mut c_void;
type PdhStatus = i32;

#[repr(C)]
struct PdhValue {
    status: u32,
    double_value: f64,
}

#[repr(C)]
struct PdhCounterItem {
    name: *const u16,
    value: PdhValue,
}

// Win64 PDH_FMT_COUNTERVALUE_ITEM_W is one pointer and one 16-byte value.
#[cfg(target_pointer_width = "64")]
const _: [(); 24] = [(); std::mem::size_of::<PdhCounterItem>()];

#[repr(C)]
struct Rect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[repr(C)]
struct MonitorInfo {
    cb_size: u32,
    monitor: Rect,
    work: Rect,
    flags: u32,
}

#[link(name = "pdh")]
extern "system" {
    fn PdhOpenQueryW(data_source: *const u16, user_data: usize, query: *mut Handle) -> PdhStatus;
    fn PdhAddEnglishCounterW(
        query: Handle,
        path: *const u16,
        user_data: usize,
        counter: *mut Handle,
    ) -> PdhStatus;
    fn PdhCollectQueryData(query: Handle) -> PdhStatus;
    fn PdhGetFormattedCounterArrayW(
        counter: Handle,
        format: u32,
        buffer_size: *mut u32,
        item_count: *mut u32,
        buffer: *mut u8,
    ) -> PdhStatus;
    fn PdhCloseQuery(query: Handle) -> PdhStatus;
}

#[link(name = "user32")]
extern "system" {
    fn GetForegroundWindow() -> Handle;
    fn GetWindowRect(window: Handle, rect: *mut Rect) -> i32;
    fn MonitorFromWindow(window: Handle, flags: u32) -> Handle;
    fn GetMonitorInfoW(monitor: Handle, info: *mut MonitorInfo) -> i32;
    fn GetWindowThreadProcessId(window: Handle, pid: *mut u32) -> u32;
    fn GetWindowLongW(window: Handle, index: i32) -> i32;
    fn GetShellWindow() -> Handle;
}

#[link(name = "kernel32")]
extern "system" {
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
    fn WaitForSingleObject(handle: Handle, millis: u32) -> u32;
    fn CloseHandle(handle: Handle) -> i32;
    fn CreateToolhelp32Snapshot(flags: u32, process_id: u32) -> Handle;
    fn Process32FirstW(snapshot: Handle, entry: *mut ProcessEntry) -> i32;
    fn Process32NextW(snapshot: Handle, entry: *mut ProcessEntry) -> i32;
}

const PDH_FMT_DOUBLE: u32 = 0x0000_0200;
const SYNCHRONIZE: u32 = 0x0010_0000;
const WAIT_TIMEOUT: u32 = 258;
const MONITOR_DEFAULTTONULL: u32 = 0;
const GWL_EXSTYLE: i32 = -20;
const WS_EX_TOOLWINDOW: i32 = 0x0000_0080;
const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
const INVALID_HANDLE_VALUE: Handle = -1isize as Handle;
const PDH_MORE_DATA: i32 = 0x800007D2u32 as i32;

#[repr(C)]
struct ProcessEntry {
    size: u32,
    usage: u32,
    process_id: u32,
    default_heap_id: usize,
    module_id: u32,
    threads: u32,
    parent_id: u32,
    base_priority: i32,
    flags: u32,
    exe: [u16; 260],
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

struct Query(Handle);
impl Drop for Query {
    fn drop(&mut self) {
        unsafe {
            PdhCloseQuery(self.0);
        }
    }
}

fn process_tree(root: u32) -> HashSet<u32> {
    let mut parents = HashMap::new();
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot.is_null() || snapshot == INVALID_HANDLE_VALUE {
            return HashSet::from([root]);
        }
        let mut entry = ProcessEntry {
            size: std::mem::size_of::<ProcessEntry>() as u32,
            usage: 0,
            process_id: 0,
            default_heap_id: 0,
            module_id: 0,
            threads: 0,
            parent_id: 0,
            base_priority: 0,
            flags: 0,
            exe: [0; 260],
        };
        if Process32FirstW(snapshot, &mut entry) != 0 {
            loop {
                parents.insert(entry.process_id, entry.parent_id);
                if Process32NextW(snapshot, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snapshot);
    }
    let mut out = HashSet::from([root]);
    let mut changed = true;
    while changed {
        changed = false;
        for (&pid, &ppid) in &parents {
            if out.contains(&ppid) && out.insert(pid) {
                changed = true;
            }
        }
    }
    out
}

// Keep a single PDH query open so the complete interval between samples
// contributes to the utilization figure, including short GPU bursts.
struct Meter {
    query: Query,
    counter: Handle,
}

impl Meter {
    fn open() -> Option<Self> {
        unsafe {
            let mut query = null_mut();
            if PdhOpenQueryW(null(), 0, &mut query) != 0 {
                return None;
            }
            let query = Query(query);
            let path = wide(r"\GPU Engine(*)\Utilization Percentage");
            let mut counter = null_mut();
            if PdhAddEnglishCounterW(query.0, path.as_ptr(), 0, &mut counter) != 0 {
                return None;
            }
            Some(Self { query, counter })
        }
    }

    fn sample(&self, excluded: &HashSet<u32>) -> Option<f64> {
        unsafe {
            if PdhCollectQueryData(self.query.0) != 0 {
                return None;
            }
            let (mut bytes, mut count) = (0u32, 0u32);
            if PdhGetFormattedCounterArrayW(
                self.counter,
                PDH_FMT_DOUBLE,
                &mut bytes,
                &mut count,
                null_mut(),
            ) != PDH_MORE_DATA
                || !(1..=16777216).contains(&bytes)
            {
                return None;
            }
            // Both the fixed-size items and their UTF-16 names live in this
            // caller-owned, 8-byte aligned buffer. Check both before borrowing.
            let mut buffer = vec![0u64; (bytes as usize + 7) / 8];
            let base = buffer.as_mut_ptr() as *mut u8;
            if PdhGetFormattedCounterArrayW(
                self.counter,
                PDH_FMT_DOUBLE,
                &mut bytes,
                &mut count,
                base,
            ) != 0
            {
                return None;
            }
            let header = count as usize * std::mem::size_of::<PdhCounterItem>();
            if header > bytes as usize || bytes as usize > buffer.len() * 8 {
                return None;
            }
            let items = std::slice::from_raw_parts(base as *const PdhCounterItem, count as usize);
            let mut engines = HashMap::new();
            for item in items {
                if item.value.status > 1 || !item.value.double_value.is_finite() {
                    continue;
                }
                let offset = (item.name as usize).wrapping_sub(base as usize);
                if offset < header || offset >= bytes as usize || offset % 2 != 0 {
                    continue;
                }
                let slice = std::slice::from_raw_parts(
                    base.add(offset) as *const u16,
                    ((bytes as usize - offset) / 2).min(1024),
                );
                let Some(end) = slice.iter().position(|x| *x == 0) else {
                    continue;
                };
                let name = String::from_utf16_lossy(&slice[..end]);
                let Some((pid, key)) = name.strip_prefix("pid_").and_then(|s| s.split_once('_'))
                else {
                    continue;
                };
                let Ok(pid) = pid.parse::<u32>() else {
                    continue;
                };
                if excluded.contains(&pid)
                    || !(key.contains("engtype_3D") || key.contains("engtype_Compute"))
                {
                    continue;
                }
                *engines.entry(key.to_owned()).or_insert(0.0) += item.value.double_value.max(0.0);
            }
            Some(engines.into_values().fold(0.0, f64::max).min(100.0))
        }
    }
}

fn fullscreen_external(excluded: &HashSet<u32>) -> bool {
    unsafe {
        let window = GetForegroundWindow();
        if window.is_null() || window == GetShellWindow() {
            return false;
        }
        let mut pid = 0;
        if GetWindowThreadProcessId(window, &mut pid) == 0 || excluded.contains(&pid) {
            return false;
        }
        if GetWindowLongW(window, GWL_EXSTYLE) & WS_EX_TOOLWINDOW != 0 {
            return false;
        }
        let monitor = MonitorFromWindow(window, MONITOR_DEFAULTTONULL);
        if monitor.is_null() {
            return false;
        }
        let mut info = MonitorInfo {
            cb_size: std::mem::size_of::<MonitorInfo>() as u32,
            monitor: Rect {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            },
            work: Rect {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            },
            flags: 0,
        };
        let mut rect = Rect {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        GetMonitorInfoW(monitor, &mut info) != 0
            && GetWindowRect(window, &mut rect) != 0
            && rect.left == info.monitor.left
            && rect.top == info.monitor.top
            && rect.right == info.monitor.right
            && rect.bottom == info.monitor.bottom
    }
}

pub fn run(parent: u32) {
    use std::io::Write;
    if parent == 0 {
        return;
    }
    let handle = unsafe { OpenProcess(SYNCHRONIZE, 0, parent) };
    if handle.is_null() {
        return;
    }
    let meter = Meter::open();
    loop {
        let excluded = process_tree(parent);
        let gpu = meter.as_ref().and_then(|m| m.sample(&excluded));
        let gpu_json = gpu
            .map(|v| format!("{v:.1}"))
            .unwrap_or_else(|| "null".into());
        let mut out = std::io::stdout().lock();
        if writeln!(
            out,
            r#"{{"fullscreen":{},"gpu":{}}}"#,
            fullscreen_external(&excluded),
            gpu_json
        )
        .is_err()
            || out.flush().is_err()
        {
            break;
        }
        if unsafe { WaitForSingleObject(handle, 2000) } != WAIT_TIMEOUT {
            break;
        }
    }
    unsafe {
        CloseHandle(handle);
    }
}
