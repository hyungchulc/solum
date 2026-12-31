//! A child of its own on Windows. Windows has no signal that asks a program to end, no process group and no way to start a program
//! with only the handles that are meant for it through the standard library, so this asks the system itself.
//!
//! A job object holds the child and everything that the child starts, from its first instruction on, and ends all of it when the
//! last handle to the job is closed. This process has one. The child gets another one, without knowing of it: when this process is
//! gone, the child can still end in order, because its stdin has ended, and what it has started goes with it. The child's own
//! handle is not inheritable, so nothing that it starts can keep the job open.
use crate::windows_text;
use std::{
    ffi::{c_void, OsStr},
    io::{self, PipeReader, PipeWriter, Read, Write},
    mem::{size_of, size_of_val},
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle},
        process::ExitStatusExt,
    },
    process::{Command, ExitStatus},
    ptr::{null, null_mut},
};

/// What the child reads as the wish to end in order. `managedLaunch.ts` knows it.
const QUIT: &[u8] = b"quit\n";

/// Declared by hand, because no crate of this package has them. Names, order and sizes are those of Microsoft's documentation of
/// each function and structure (learn.microsoft.com/windows/win32/api).
mod kernel {
    use super::*;

    pub const HANDLE_FLAG_INHERIT: u32 = 1;
    pub const DUPLICATE_SAME_ACCESS: u32 = 2;
    pub const CREATE_UNICODE_ENVIRONMENT: u32 = 0x0000_0400;
    pub const EXTENDED_STARTUPINFO_PRESENT: u32 = 0x0008_0000;
    pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    pub const STARTF_USESTDHANDLES: u32 = 0x0000_0100;
    pub const PROC_THREAD_ATTRIBUTE_HANDLE_LIST: usize = 0x0002_0002;
    pub const PROC_THREAD_ATTRIBUTE_JOB_LIST: usize = 0x0002_000D;
    pub const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: i32 = 9;
    pub const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;
    pub const WAIT_OBJECT_0: u32 = 0;
    pub const WAIT_TIMEOUT: u32 = 258;
    pub const INFINITE: u32 = u32::MAX;

    /// STARTUPINFOEXW, with the STARTUPINFOW in it.
    #[repr(C)]
    pub struct StartupInfo {
        pub size: u32,
        pub reserved: *mut u16,
        pub desktop: *mut u16,
        pub title: *mut u16,
        pub x: u32,
        pub y: u32,
        pub x_size: u32,
        pub y_size: u32,
        pub x_count_chars: u32,
        pub y_count_chars: u32,
        pub fill_attribute: u32,
        pub flags: u32,
        pub show_window: u16,
        pub reserved_size: u16,
        pub reserved_bytes: *mut u8,
        pub input: RawHandle,
        pub output: RawHandle,
        pub errors: RawHandle,
        pub attributes: *mut c_void,
    }
    /// PROCESS_INFORMATION
    #[repr(C)]
    pub struct ProcessInformation {
        pub process: RawHandle,
        pub thread: RawHandle,
        pub process_id: u32,
        pub thread_id: u32,
    }
    /// JOBOBJECT_EXTENDED_LIMIT_INFORMATION, with the basic limits in it. IO_COUNTERS are six numbers of 64 bits.
    #[repr(C)]
    pub struct JobLimits {
        pub per_process_user_time_limit: i64,
        pub per_job_user_time_limit: i64,
        pub limit_flags: u32,
        pub minimum_working_set_size: usize,
        pub maximum_working_set_size: usize,
        pub active_process_limit: u32,
        pub affinity: usize,
        pub priority_class: u32,
        pub scheduling_class: u32,
        pub io: [u64; 6],
        pub process_memory_limit: usize,
        pub job_memory_limit: usize,
        pub peak_process_memory_used: usize,
        pub peak_job_memory_used: usize,
    }
    #[cfg(target_pointer_width = "64")]
    const _: () = {
        assert!(size_of::<StartupInfo>() == 112);
        assert!(size_of::<ProcessInformation>() == 24);
        assert!(size_of::<JobLimits>() == 144);
    };

    #[link(name = "kernel32")]
    extern "system" {
        pub fn CreateProcessW(
            application: *const u16,
            command_line: *mut u16,
            process_attributes: *const c_void,
            thread_attributes: *const c_void,
            inherit_handles: i32,
            flags: u32,
            environment: *const c_void,
            directory: *const u16,
            startup: *const StartupInfo,
            information: *mut ProcessInformation,
        ) -> i32;
        pub fn InitializeProcThreadAttributeList(
            list: *mut c_void,
            count: u32,
            flags: u32,
            size: *mut usize,
        ) -> i32;
        pub fn UpdateProcThreadAttribute(
            list: *mut c_void,
            flags: u32,
            attribute: usize,
            value: *const c_void,
            size: usize,
            previous: *mut c_void,
            returned: *const usize,
        ) -> i32;
        pub fn DeleteProcThreadAttributeList(list: *mut c_void);
        pub fn CreateJobObjectW(attributes: *const c_void, name: *const u16) -> RawHandle;
        pub fn SetInformationJobObject(
            job: RawHandle,
            class: i32,
            information: *const c_void,
            size: u32,
        ) -> i32;
        pub fn TerminateJobObject(job: RawHandle, code: u32) -> i32;
        pub fn SetHandleInformation(handle: RawHandle, mask: u32, flags: u32) -> i32;
        pub fn DuplicateHandle(
            from: RawHandle,
            handle: RawHandle,
            to: RawHandle,
            duplicate: *mut RawHandle,
            access: u32,
            inherit: i32,
            options: u32,
        ) -> i32;
        pub fn GetCurrentProcess() -> RawHandle;
        pub fn PeekNamedPipe(
            pipe: RawHandle,
            buffer: *mut c_void,
            size: u32,
            read: *mut u32,
            available: *mut u32,
            left: *mut u32,
        ) -> i32;
        pub fn WaitForSingleObject(handle: RawHandle, milliseconds: u32) -> u32;
        pub fn GetExitCodeProcess(process: RawHandle, code: *mut u32) -> i32;
    }
}
use kernel as k;

/// What a function that answers with zero for a failure has said.
fn done(answer: i32) -> io::Result<()> {
    if answer == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}
fn refused() -> io::Error {
    io::ErrorKind::InvalidInput.into()
}

pub type Input = PipeWriter;
type Pipes = (Input, Output, Output);

/// The parent's end of a pipe that the child writes to. Reading does not wait: with nothing there it says `WouldBlock`.
pub struct Output(PipeReader);
impl Read for Output {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let mut available = 0;
        // SAFETY: our own open handle, and nothing but the number of bytes is asked for.
        let peeked = done(unsafe {
            k::PeekNamedPipe(
                self.0.as_raw_handle(),
                null_mut(),
                0,
                null_mut(),
                &mut available,
                null_mut(),
            )
        });
        match peeked {
            // Nobody has the other end any more, and everything was read.
            Err(error) if error.kind() == io::ErrorKind::BrokenPipe => Ok(0),
            Err(error) => Err(error),
            Ok(()) if available == 0 => Err(io::ErrorKind::WouldBlock.into()),
            Ok(()) => {
                let size = buf.len().min(available as usize);
                self.0.read(&mut buf[..size])
            }
        }
    }
}

pub struct Process {
    process: OwnedHandle,
    job: OwnedHandle,
    id: u32,
    ended: Option<ExitStatus>,
}
impl Process {
    pub fn id(&self) -> u32 {
        self.id
    }
    /// With the child also ends what it has started and left behind.
    pub fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
        self.wait_for(0)
    }
    pub fn wait(&mut self) -> io::Result<ExitStatus> {
        self.wait_for(k::INFINITE)?.ok_or_else(refused)
    }
    /// The child and everything that it has started, at once.
    pub fn kill(&mut self) -> io::Result<()> {
        // SAFETY: our own job, and only our child and what it has started are in it.
        done(unsafe { k::TerminateJobObject(self.job.as_raw_handle(), 1) })
    }
    fn wait_for(&mut self, milliseconds: u32) -> io::Result<Option<ExitStatus>> {
        if self.ended.is_none() {
            let process = self.process.as_raw_handle();
            // SAFETY: our own open handle, which also keeps the number of the process from being given away.
            match unsafe { k::WaitForSingleObject(process, milliseconds) } {
                k::WAIT_OBJECT_0 => {}
                k::WAIT_TIMEOUT => return Ok(None),
                _ => return Err(io::Error::last_os_error()),
            }
            let mut code = 0;
            // SAFETY: as above.
            done(unsafe { k::GetExitCodeProcess(process, &mut code) })?;
            self.ended = Some(ExitStatus::from_raw(code));
            let _ = self.kill();
        }
        Ok(self.ended)
    }
}

/// Asks by the pipe that the challenge came through. Its buffer has room for it, so this does not wait for the child.
pub fn ask(_child: &Process, input: Option<&mut Input>) -> bool {
    input.is_some_and(|input| input.write_all(QUIT).is_ok())
}

/// Starts exactly the program file that the command names, with the arguments, the folder and the environment that are set on it.
/// Nothing of our own environment goes along by itself. Only its three standard streams are inherited, whatever else of ours is
/// inheritable. Our ends of the pipes never are.
pub fn spawn(command: &mut Command) -> io::Result<(Process, io::Result<Pipes>)> {
    let wide = |text: &OsStr| text.encode_wide().collect::<Vec<u16>>();
    let ended = |text: &OsStr| {
        let units = wide(text);
        (!units.contains(&0)).then(|| [units, vec![0]].concat())
    };
    let program = std::path::Path::new(command.get_program());
    if !program.is_absolute() {
        return Err(refused());
    }
    let application = ended(program.as_os_str()).ok_or_else(refused)?;
    let args: Vec<_> = command.get_args().map(wide).collect();
    let mut line =
        windows_text::command_line(&wide(program.as_os_str()), &args).ok_or_else(refused)?;
    let values = command
        .get_envs()
        .filter_map(|(name, value)| Some((wide(name), wide(value?))));
    let environment = windows_text::environment(values).ok_or_else(refused)?;
    let folder = match command.get_current_dir() {
        Some(folder) => Some(ended(folder.as_os_str()).ok_or_else(refused)?),
        None => None,
    };

    let (child_input, input) = io::pipe()?;
    let (output, child_output) = io::pipe()?;
    let (errors, child_errors) = io::pipe()?;
    let streams = [
        child_input.as_raw_handle(),
        child_output.as_raw_handle(),
        child_errors.as_raw_handle(),
    ];
    for stream in streams {
        // SAFETY: the child's ends, which are open until this function returns.
        done(unsafe {
            k::SetHandleInformation(stream, k::HANDLE_FLAG_INHERIT, k::HANDLE_FLAG_INHERIT)
        })?;
    }
    let job = new_job()?;
    let jobs = [job.as_raw_handle()];
    let mut attributes = Attributes::new(2)?;
    // SAFETY: both arrays live until after the process was created.
    unsafe {
        attributes.set(k::PROC_THREAD_ATTRIBUTE_HANDLE_LIST, &streams)?;
        attributes.set(k::PROC_THREAD_ATTRIBUTE_JOB_LIST, &jobs)?;
    }
    let startup = k::StartupInfo {
        size: size_of::<k::StartupInfo>() as u32,
        reserved: null_mut(),
        desktop: null_mut(),
        title: null_mut(),
        x: 0,
        y: 0,
        x_size: 0,
        y_size: 0,
        x_count_chars: 0,
        y_count_chars: 0,
        fill_attribute: 0,
        flags: k::STARTF_USESTDHANDLES,
        show_window: 0,
        reserved_size: 0,
        reserved_bytes: null_mut(),
        input: streams[0],
        output: streams[1],
        errors: streams[2],
        attributes: attributes.list(),
    };
    let mut made = k::ProcessInformation {
        process: null_mut(),
        thread: null_mut(),
        process_id: 0,
        thread_id: 0,
    };
    // SAFETY: every text ends with a zero, the line is ours to be changed, and everything lives until the call returns.
    done(unsafe {
        k::CreateProcessW(
            application.as_ptr(),
            line.as_mut_ptr(),
            null(),
            null(),
            1,
            k::CREATE_NO_WINDOW | k::CREATE_UNICODE_ENVIRONMENT | k::EXTENDED_STARTUPINFO_PRESENT,
            environment.as_ptr().cast(),
            folder.as_ref().map_or(null(), |folder| folder.as_ptr()),
            &startup,
            &mut made,
        )
    })?;
    // SAFETY: two new handles that belong to us. The one of the thread is not needed.
    let process = unsafe {
        drop(OwnedHandle::from_raw_handle(made.thread));
        OwnedHandle::from_raw_handle(made.process)
    };
    let mut child = Process {
        process,
        job,
        id: made.process_id,
        ended: None,
    };
    // Until this is done the child waits for its challenge and has started nothing. The number of the new handle is of no use here.
    let mut theirs = null_mut();
    // SAFETY: open handles of ours. The new one belongs to the child and is closed with it.
    let given = done(unsafe {
        k::DuplicateHandle(
            k::GetCurrentProcess(),
            child.job.as_raw_handle(),
            child.process.as_raw_handle(),
            &mut theirs,
            0,
            0,
            k::DUPLICATE_SAME_ACCESS,
        )
    });
    if let Err(error) = given {
        let _ = child.kill();
        return Err(error);
    }
    Ok((child, Ok((input, Output(output), Output(errors)))))
}

/// Everything in it ends when its last handle is closed. It allows no breakaway, so nothing in it can leave it, also not through
/// the job that Node has for its own children, which allows it.
fn new_job() -> io::Result<OwnedHandle> {
    // SAFETY: no name and the usual rights. The new handle belongs to us, and is not inheritable.
    let job = unsafe { k::CreateJobObjectW(null(), null()) };
    if job.is_null() {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: as above.
    let job = unsafe { OwnedHandle::from_raw_handle(job) };
    // SAFETY: only numbers, for which zero means no limit.
    let mut limits: k::JobLimits = unsafe { std::mem::zeroed() };
    limits.limit_flags = k::JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    // SAFETY: a structure of the size that is told with it.
    done(unsafe {
        k::SetInformationJobObject(
            job.as_raw_handle(),
            k::JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
            (&raw const limits).cast(),
            size_of::<k::JobLimits>() as u32,
        )
    })?;
    Ok(job)
}

/// What a new process gets beside the usual. In `usize`, so that it lies as Windows needs it.
struct Attributes(Vec<usize>);
impl Attributes {
    fn new(count: u32) -> io::Result<Self> {
        let mut size = 0;
        // SAFETY: without a list it only says how large one is, and calls that a failure.
        unsafe { k::InitializeProcThreadAttributeList(null_mut(), count, 0, &mut size) };
        if size == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut room = vec![0usize; size.div_ceil(size_of::<usize>())];
        // SAFETY: at least as large as was asked for.
        done(unsafe {
            k::InitializeProcThreadAttributeList(room.as_mut_ptr().cast(), count, 0, &mut size)
        })?;
        Ok(Self(room))
    }
    fn list(&mut self) -> *mut c_void {
        self.0.as_mut_ptr().cast()
    }
    /// SAFETY: `handles` is only pointed to, so it has to live for as long as this list is used.
    unsafe fn set(&mut self, attribute: usize, handles: &[RawHandle]) -> io::Result<()> {
        done(k::UpdateProcThreadAttribute(
            self.list(),
            0,
            attribute,
            handles.as_ptr().cast(),
            size_of_val(handles),
            null_mut(),
            null(),
        ))
    }
}
impl Drop for Attributes {
    fn drop(&mut self) {
        // SAFETY: it was made in `new`.
        unsafe { k::DeleteProcThreadAttributeList(self.list()) }
    }
}
