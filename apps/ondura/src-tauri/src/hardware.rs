//! What the Ondura agent (`agent.rs`) tells the organisation's Ondura server
//! about this computer: its hardware and operating system.
//!
//! Nothing here is about the person at the computer: no user names, files,
//! programs, network addresses. The fields are those of the server's
//! `agents::Report`; what can't be found out stays empty.

use serde::Serialize;

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub computer: String,
    pub os: String,
    pub os_version: String,
    pub arch: String,
    #[serde(flatten)]
    pub hardware: Hardware,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hardware {
    pub manufacturer: String,
    pub model: String,
    pub serial: String,
    pub board: String,
    pub bios: String,
    pub cpu: String,
    pub cores: u32,
    pub memory: u64,
    pub disks: Vec<Disk>,
    pub system_total: u64,
    pub system_free: u64,
    pub graphics: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Disk {
    pub model: String,
    pub size: u64,
    /// `ssd`, `hdd` or empty.
    pub kind: &'static str,
}

/// The computer's data.
pub fn report() -> Report {
    let (os, os_version) = system::os();
    Report { computer: crate::drive_sync::computer_name(), os, os_version, arch: std::env::consts::ARCH.into(), hardware: system::hardware() }
}

/// A text the maker of the computer filled in; many leave what the maker of
/// the mainboard put there.
fn filled(s: &str) -> String {
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let l = s.to_ascii_lowercase();
    let empty = l.is_empty()
        || ["to be filled", "o.e.m", "default string", "not specified", "not applicable", "not available", "system serial", "system product", "system manufacturer", "system version", "chassis serial", "base board serial", "serial number", "type1product", "undefined"].iter().any(|p| l.contains(p))
        || matches!(l.as_str(), "none" | "n/a" | "na" | "oem" | "unknown" | "invalid" | "123456789" | "1234567890" | "0123456789")
        || l.chars().all(|c| matches!(c, '0' | '.' | '-' | ' ' | 'x' | 'f'));
    if empty { String::new() } else { s }
}

/// The first of several texts that says something.
fn first<const N: usize>(texts: [&str; N]) -> String {
    texts.into_iter().map(filled).find(|t| !t.is_empty()).unwrap_or_default()
}

fn joined(a: &str, b: &str) -> String {
    [filled(a), filled(b)].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ")
}

/// The computer's own description of itself (SMBIOS), as Windows hands it
/// out (`RawSMBIOSData` without its header).
#[cfg(any(windows, test))]
#[derive(Debug, Default, PartialEq)]
struct Smbios {
    bios: [String; 2],
    /// Manufacturer, product, version, serial number.
    system: [String; 4],
    /// Manufacturer, product, serial number.
    board: [String; 3],
    chassis_serial: String,
}

#[cfg(any(windows, test))]
impl Smbios {
    fn parse(mut data: &[u8]) -> Smbios {
        let mut out = Smbios::default();
        let mut seen = [false; 4];
        while data.len() >= 4 {
            let (kind, len) = (data[0], data[1] as usize);
            if len < 4 || len > data.len() {
                break;
            }
            let (head, rest) = data.split_at(len);
            // The texts follow, each ended by a zero, the last by two.
            let end = rest.windows(2).position(|w| w == [0, 0]).unwrap_or(rest.len());
            let texts: Vec<&[u8]> = rest[..end].split(|b| *b == 0).collect();
            let text = |at: usize| -> String {
                let n = head.get(at).copied().unwrap_or(0) as usize;
                n.checked_sub(1).and_then(|n| texts.get(n)).map(|t| String::from_utf8_lossy(t).trim().to_string()).unwrap_or_default()
            };
            // A computer may have several boards; the first is the main one.
            if kind < 4 && !std::mem::replace(&mut seen[kind as usize], true) {
                match kind {
                    0 => out.bios = [text(4), text(5)],
                    1 => out.system = [text(4), text(5), text(6), text(7)],
                    2 => out.board = [text(4), text(5), text(7)],
                    _ => out.chassis_serial = text(7),
                }
            }
            data = rest.get(end + 2..).unwrap_or_default();
        }
        out
    }

    fn fill(&self, h: &mut Hardware) {
        h.manufacturer = first([&self.system[0], &self.board[0]]);
        // Lenovo puts the name people know into the version.
        let lenovo = self.system[0].eq_ignore_ascii_case("lenovo") && !filled(&self.system[2]).is_empty();
        h.model = if lenovo { joined(&self.system[2], &format!("({})", self.system[1])) } else { first([&self.system[1], &self.board[1]]) };
        h.serial = first([&self.system[3], &self.chassis_serial, &self.board[2]]);
        h.board = joined(&self.board[0], &self.board[1]);
        h.bios = joined(&self.bios[0], &self.bios[1]);
    }
}

#[cfg(target_os = "linux")]
mod system {
    use std::path::Path;

    use super::{Disk, Hardware, filled, first, joined};

    fn read(path: impl AsRef<Path>) -> String {
        std::fs::read(path).map(|b| String::from_utf8_lossy(&b).trim().to_string()).unwrap_or_default()
    }

    pub fn os() -> (String, String) {
        let text = read("/etc/os-release");
        let value = |key: &str| text.lines().find_map(|l| l.strip_prefix(key)?.strip_prefix('=')).map(|v| v.trim_matches(['"', '\'']).to_string()).unwrap_or_default();
        let name = [value("PRETTY_NAME"), value("NAME"), "Linux".into()].into_iter().find(|n| !n.is_empty()).unwrap_or_default();
        (name, read("/proc/sys/kernel/osrelease"))
    }

    pub fn hardware() -> Hardware {
        let dmi = |name: &str| read(Path::new("/sys/class/dmi/id").join(name));
        let cpuinfo = read("/proc/cpuinfo");
        let of_cpu = |key: &str| cpuinfo.lines().find_map(|l| l.split_once(':').filter(|(k, _)| k.trim() == key)).map(|(_, v)| v.trim().to_string()).unwrap_or_default();
        let memory = read("/proc/meminfo").lines().find_map(|l| l.strip_prefix("MemTotal:")?.trim().split(' ').next()?.parse::<u64>().ok()).unwrap_or(0) * 1024;
        let (system_total, system_free) = space(c"/");
        let lenovo = dmi("sys_vendor").eq_ignore_ascii_case("lenovo") && !filled(&dmi("product_version")).is_empty();
        Hardware {
            manufacturer: first([&dmi("sys_vendor"), &dmi("board_vendor")]),
            model: if lenovo { joined(&dmi("product_version"), &format!("({})", dmi("product_name"))) } else { first([&dmi("product_name"), &dmi("board_name"), &read("/sys/firmware/devicetree/base/model").replace('\0', "")]) },
            serial: first([&dmi("product_serial"), &dmi("chassis_serial"), &dmi("board_serial"), &read("/sys/firmware/devicetree/base/serial-number").replace('\0', "")]),
            board: joined(&dmi("board_vendor"), &dmi("board_name")),
            bios: joined(&dmi("bios_vendor"), &dmi("bios_version")),
            cpu: first([&of_cpu("model name"), &of_cpu("Model")]),
            cores: std::thread::available_parallelism().map_or(0, |n| n.get() as u32),
            memory,
            disks: disks(),
            system_total,
            system_free,
            graphics: graphics(),
        }
    }

    fn space(path: &std::ffi::CStr) -> (u64, u64) {
        // SAFETY: plain data struct filled by the call; the path is a C string.
        unsafe {
            let mut s: libc::statvfs = std::mem::zeroed();
            if libc::statvfs(path.as_ptr(), &mut s) != 0 {
                return (0, 0);
            }
            (s.f_blocks as u64 * s.f_frsize as u64, s.f_bavail as u64 * s.f_frsize as u64)
        }
    }

    fn disks() -> Vec<Disk> {
        let mut names: Vec<_> = std::fs::read_dir("/sys/block").into_iter().flatten().flatten().map(|e| e.path()).collect();
        names.sort();
        // Without a device behind it: loop, RAM, mapper. USB sticks and
        // card readers are no part of the computer.
        names
            .into_iter()
            .filter(|p| p.join("device").exists() && read(p.join("removable")) != "1" && !p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("sr")))
            .map(|p| Disk {
                model: filled(&read(p.join("device/model"))),
                size: read(p.join("size")).parse::<u64>().unwrap_or(0) * 512,
                kind: match read(p.join("queue/rotational")).as_str() {
                    "0" => "ssd",
                    "1" => "hdd",
                    _ => "",
                },
            })
            // (What is smaller is no drive people know of.)
            .filter(|d| d.size >= 1 << 30)
            .collect()
    }

    fn graphics() -> Vec<String> {
        let ids = ["/usr/share/misc/pci.ids", "/usr/share/hwdata/pci.ids"].iter().map(read).find(|t| !t.is_empty()).unwrap_or_default();
        let mut out = Vec::new();
        for dev in std::fs::read_dir("/sys/bus/pci/devices").into_iter().flatten().flatten().map(|e| e.path()) {
            if !read(dev.join("class")).starts_with("0x03") {
                continue;
            }
            let id = |f: &str| read(dev.join(f)).trim_start_matches("0x").to_string();
            out.push(pci_name(&ids, &id("vendor"), &id("device")));
        }
        out.sort();
        out
    }

    /// The name of a device from the list of the PCI ids.
    pub(super) fn pci_name(ids: &str, vendor: &str, device: &str) -> String {
        let mut lines = ids.lines().skip_while(|l| !l.starts_with(vendor));
        let Some(maker) = lines.next().filter(|_| !vendor.is_empty()) else { return format!("PCI {vendor}:{device}") };
        let maker = maker[vendor.len()..].trim();
        let name = lines.take_while(|l| l.starts_with('\t') || l.starts_with('#')).find_map(|l| l.strip_prefix('\t')?.strip_prefix(device));
        format!("{maker} {}", name.map_or(device, str::trim))
    }
}

#[cfg(windows)]
mod system {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{BusTypeMmc, BusTypeSd, BusTypeUsb, CreateFileW, FILE_SHARE_READ, FILE_SHARE_WRITE, GetDiskFreeSpaceExW, OPEN_EXISTING};
    use windows_sys::Win32::System::IO::DeviceIoControl;
    use windows_sys::Win32::System::Ioctl::{
        DEVICE_SEEK_PENALTY_DESCRIPTOR, DISK_GEOMETRY_EX, IOCTL_DISK_GET_DRIVE_GEOMETRY_EX, IOCTL_STORAGE_QUERY_PROPERTY, PropertyStandardQuery, STORAGE_DEVICE_DESCRIPTOR, STORAGE_PROPERTY_ID, STORAGE_PROPERTY_QUERY,
        StorageDeviceProperty, StorageDeviceSeekPenaltyProperty,
    };
    use windows_sys::Win32::System::Registry::{HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RegGetValueW};
    use windows_sys::Win32::System::SystemInformation::{GetSystemFirmwareTable, GlobalMemoryStatusEx, MEMORYSTATUSEX, RSMB};

    use super::{Disk, Hardware, Smbios, filled};

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// A text of the machine's registry.
    fn registry(key: &str, value: &str) -> String {
        let (key, value) = (wide(key), wide(value));
        let mut buf = [0u16; 512];
        let mut size = std::mem::size_of_val(&buf) as u32;
        // SAFETY: the buffers outlive the call and `size` is the buffer's.
        let ok = unsafe { RegGetValueW(HKEY_LOCAL_MACHINE, key.as_ptr(), value.as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), buf.as_mut_ptr().cast(), &mut size) } == 0;
        if !ok {
            return String::new();
        }
        let end = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..end])
    }

    pub fn os() -> (String, String) {
        const KEY: &str = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion";
        let build = registry(KEY, "CurrentBuildNumber");
        let mut name = registry(KEY, "ProductName");
        // Windows 11 still calls itself Windows 10 there.
        if build.parse::<u32>().unwrap_or(0) >= 22000 {
            name = name.replacen("Windows 10", "Windows 11", 1);
        }
        let version = registry(KEY, "DisplayVersion");
        let version = if version.is_empty() { build } else { format!("{version} (Build {build})") };
        (if name.is_empty() { "Windows".into() } else { name }, version)
    }

    pub fn hardware() -> Hardware {
        let mut h = Hardware::default();
        smbios().fill(&mut h);
        h.cpu = filled(&registry(r"HARDWARE\DESCRIPTION\System\CentralProcessor\0", "ProcessorNameString"));
        h.cores = std::thread::available_parallelism().map_or(0, |n| n.get() as u32);
        // SAFETY: plain data structs filled by the calls.
        unsafe {
            let mut m: MEMORYSTATUSEX = std::mem::zeroed();
            m.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
            if GlobalMemoryStatusEx(&mut m) != 0 {
                h.memory = m.ullTotalPhys;
            }
            let drive = wide(&format!("{}\\", std::env::var("SystemDrive").unwrap_or_else(|_| "C:".into())));
            GetDiskFreeSpaceExW(drive.as_ptr(), std::ptr::null_mut(), &mut h.system_total, &mut h.system_free);
        }
        h.disks = (0..32).filter_map(disk).collect();
        const DISPLAY: &str = r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}";
        for n in 0..16 {
            let name = filled(&registry(&format!(r"{DISPLAY}\{n:04}"), "DriverDesc"));
            if !name.is_empty() && !h.graphics.contains(&name) {
                h.graphics.push(name);
            }
        }
        h
    }

    fn smbios() -> Smbios {
        // SAFETY: asked for the size first, then filled up to that size.
        let data = unsafe {
            let size = GetSystemFirmwareTable(RSMB, 0, std::ptr::null_mut(), 0);
            let mut data = vec![0u8; size as usize];
            let got = GetSystemFirmwareTable(RSMB, 0, data.as_mut_ptr().cast(), size);
            data.truncate(got as usize);
            data
        };
        // Calling method, version (2), revision, length (4 bytes).
        Smbios::parse(data.get(8..).unwrap_or_default())
    }

    struct Open(HANDLE);

    impl Drop for Open {
        fn drop(&mut self) {
            // SAFETY: a handle this struct owns.
            unsafe { CloseHandle(self.0) };
        }
    }

    impl Open {
        /// What the drive says about itself; the number of bytes written.
        fn property(&self, id: STORAGE_PROPERTY_ID, out: &mut [u64]) -> usize {
            let query = STORAGE_PROPERTY_QUERY { PropertyId: id, QueryType: PropertyStandardQuery, AdditionalParameters: [0] };
            let mut got = 0u32;
            // SAFETY: both buffers outlive the call and are given with their sizes.
            let ok = unsafe { DeviceIoControl(self.0, IOCTL_STORAGE_QUERY_PROPERTY, (&raw const query).cast(), std::mem::size_of_val(&query) as u32, out.as_mut_ptr().cast(), std::mem::size_of_val(out) as u32, &mut got, std::ptr::null_mut()) } != 0;
            if ok { got as usize } else { 0 }
        }
    }

    /// The drive `n`. It is opened without any right to its contents.
    fn disk(n: u32) -> Option<Disk> {
        let path = wide(&format!(r"\\.\PhysicalDrive{n}"));
        // SAFETY: the path outlives the call.
        let handle = unsafe { CreateFileW(path.as_ptr(), 0, FILE_SHARE_READ | FILE_SHARE_WRITE, std::ptr::null(), OPEN_EXISTING, 0, std::ptr::null_mut()) };
        if handle == INVALID_HANDLE_VALUE {
            return None;
        }
        let drive = Open(handle);
        // (u64: the structs in there want to be aligned.)
        let mut buf = [0u64; 512];
        let mut model = String::new();
        let got = drive.property(StorageDeviceProperty, &mut buf).min(std::mem::size_of_val(&buf));
        if got >= std::mem::size_of::<STORAGE_DEVICE_DESCRIPTOR>() {
            // SAFETY: the buffer is aligned and holds the whole struct.
            let d = unsafe { &*buf.as_ptr().cast::<STORAGE_DEVICE_DESCRIPTOR>() };
            // Sticks and cards are no part of the computer.
            if d.RemovableMedia || [BusTypeUsb, BusTypeSd, BusTypeMmc].contains(&d.BusType) {
                return None;
            }
            // SAFETY: the same buffer, as bytes.
            let bytes = unsafe { std::slice::from_raw_parts(buf.as_ptr().cast::<u8>(), got) };
            let text = |at: u32| bytes.get(at as usize..).filter(|_| at > 0).map(|b| String::from_utf8_lossy(b.split(|c| *c == 0).next().unwrap_or_default()).into_owned()).unwrap_or_default();
            model = super::joined(&text(d.VendorIdOffset), &text(d.ProductIdOffset));
        }
        let mut geometry = [0u64; 32];
        let mut done = 0u32;
        // SAFETY: the buffer outlives the call and is given with its size.
        let ok = unsafe { DeviceIoControl(drive.0, IOCTL_DISK_GET_DRIVE_GEOMETRY_EX, std::ptr::null(), 0, geometry.as_mut_ptr().cast(), std::mem::size_of_val(&geometry) as u32, &mut done, std::ptr::null_mut()) } != 0;
        // SAFETY: aligned, large enough and filled by the call.
        let size = if ok { unsafe { (*geometry.as_ptr().cast::<DISK_GEOMETRY_EX>()).DiskSize as u64 } } else { 0 };
        let mut seek = [0u64; 4];
        let kind = if drive.property(StorageDeviceSeekPenaltyProperty, &mut seek) >= std::mem::size_of::<DEVICE_SEEK_PENALTY_DESCRIPTOR>() {
            // SAFETY: aligned, large enough and filled by the call.
            if unsafe { (*seek.as_ptr().cast::<DEVICE_SEEK_PENALTY_DESCRIPTOR>()).IncursSeekPenalty } { "hdd" } else { "ssd" }
        } else {
            ""
        };
        (size > 0).then_some(Disk { model, size, kind })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(kind: u8, refs: &[u8], texts: &[&str]) -> Vec<u8> {
        let mut d = vec![kind, 4 + refs.len() as u8, 0, 0];
        d.extend(refs);
        for t in texts {
            d.extend(t.as_bytes());
            d.push(0);
        }
        d.push(0);
        if texts.is_empty() {
            d.push(0);
        }
        d
    }

    #[test]
    fn a_computer_describes_itself() {
        let mut data = entry(0, &[1, 2], &["HP", "T76 Ver. 01.12.00"]);
        data.extend(entry(4, &[], &[]));
        data.extend(entry(1, &[1, 2, 0, 3], &["HP", "HP EliteBook 840 G8", "5CG1234XYZ"]));
        data.extend(entry(2, &[1, 2, 0, 0], &["HP", "8AB8"]));
        data.extend(entry(2, &[1, 2, 0, 0], &["Second", "board"]));
        let mut h = Hardware::default();
        Smbios::parse(&data).fill(&mut h);
        assert_eq!((h.manufacturer.as_str(), h.model.as_str(), h.serial.as_str(), h.board.as_str(), h.bios.as_str()), ("HP", "HP EliteBook 840 G8", "5CG1234XYZ", "HP 8AB8", "HP T76 Ver. 01.12.00"));
        // Built from parts: what the board says.
        let mut data = entry(1, &[1, 2, 0, 3], &["System manufacturer", "System Product Name", "To be filled by O.E.M."]);
        data.extend(entry(2, &[1, 2, 0, 3], &["ASUSTeK COMPUTER INC.", "ROG STRIX B550-F", "2101234567"]));
        data.extend(entry(3, &[1, 0, 0, 1], &["Default string"]));
        let mut h = Hardware::default();
        Smbios::parse(&data).fill(&mut h);
        assert_eq!((h.manufacturer.as_str(), h.model.as_str(), h.serial.as_str()), ("ASUSTeK COMPUTER INC.", "ROG STRIX B550-F", "2101234567"));
        let mut h = Hardware::default();
        Smbios::parse(&entry(1, &[1, 2, 3, 4], &["LENOVO", "20XW", "ThinkPad X1 Carbon Gen 9", "PF2ABCDE"])).fill(&mut h);
        assert_eq!(h.model, "ThinkPad X1 Carbon Gen 9 (20XW)");
    }

    #[test]
    fn a_broken_table_ends() {
        for data in [&[][..], &[1], &[1, 0, 0, 0, 0], &[1, 3, 0, 0], &[1, 200, 0, 0, 5], &[1, 8, 0, 0, 1, 9, 255, 3], &[1, 8, 0, 0, 1, 1, 1, 1, b'x', 0], &[0xff; 64]] {
            Smbios::parse(data);
        }
    }

    #[test]
    fn placeholders_are_no_serial_numbers() {
        for t in ["To Be Filled By O.E.M.", "Default string", "System Serial Number", "0000000", "None", "Not Specified", " ", "xxxxxxxx"] {
            assert_eq!(filled(t), "", "{t}");
        }
        assert_eq!(filled("  5CG1234XYZ \n"), "5CG1234XYZ");
    }

    #[test]
    fn a_report_is_about_the_computer_only() {
        let mut full = serde_json::to_value(report()).unwrap();
        assert!(full.get("serial").is_some() && full.get("systemTotal").is_some());
        // Nothing about the person (the computer's name is whatever they chose).
        full.as_object_mut().unwrap().remove("computer");
        if let Ok(user) = std::env::var("USER").or_else(|_| std::env::var("USERNAME"))
            && user.len() > 4
        {
            assert!(!full.to_string().contains(&user));
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn graphics_cards_have_names() {
        let ids = "# list\n10de  NVIDIA Corporation\n\t2484  GA104 [GeForce RTX 3070]\n\t\t1043 8812  ASUS\n8086  Intel Corporation\n\t9a49  TigerLake-LP GT2\n";
        assert_eq!(system::pci_name(ids, "8086", "9a49"), "Intel Corporation TigerLake-LP GT2");
        assert_eq!(system::pci_name(ids, "10de", "9a49"), "NVIDIA Corporation 9a49");
        assert_eq!(system::pci_name(ids, "1002", "1"), "PCI 1002:1");
    }
}
