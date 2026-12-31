// Runs cmd.exe with the arguments it gets and the rights of an ordinary window, and ends when that ends.
//
// Without anyone logged in, Windows gives a scheduled task of someone who may become an administrator all of those
// rights, also with -RunLevel Limited (measured on Windows 11 on 2026-12-30). An ordinary window then may not see the
// virtual machine, and files that this person can change would run as administrator. Windows has no command for this
// that also waits and works without a desktop.
//
// install.ps1 compiles it with the compiler of Windows, which only knows C# 5. What it opens is closed by its end.
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;

static class Limited {
  // Names and values are those of the Windows SDK (winnt.h, winbase.h).
  const uint TOKEN_ASSIGN_PRIMARY = 0x01, TOKEN_DUPLICATE = 0x02, TOKEN_QUERY = 0x08, TOKEN_ADJUST_DEFAULT = 0x80;
  const uint LUA_TOKEN = 0x4; // without the rights of an administrator, as after logging in
  const int TokenOwner = 4, TokenDefaultDacl = 6, TokenIntegrityLevel = 25;
  const int SE_GROUP_INTEGRITY = 0x20;
  const int GENERIC_ALL = 0x10000000;
  const uint CREATE_NO_WINDOW = 0x08000000;
  const uint INFINITE = 0xFFFFFFFF;
  const string LocalSystem = "S-1-5-18", MediumIntegrity = "S-1-16-8192";

  [StructLayout(LayoutKind.Sequential)]
  struct STARTUPINFO {
    public int cb;
    public IntPtr lpReserved, lpDesktop, lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2;
    public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct PROCESS_INFORMATION {
    public IntPtr hProcess, hThread;
    public int dwProcessId, dwThreadId;
  }

  [DllImport("kernel32")]
  static extern IntPtr GetCurrentProcess();

  [DllImport("advapi32", SetLastError = true)]
  static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);

  [DllImport("advapi32", SetLastError = true)]
  static extern bool CreateRestrictedToken(
    IntPtr token, uint flags,
    int disableCount, IntPtr disable, int deleteCount, IntPtr delete, int restrictCount, IntPtr restrict,
    out IntPtr limited);

  [DllImport("advapi32", SetLastError = true)]
  static extern bool SetTokenInformation(IntPtr token, int what, IntPtr value, int size);

  [DllImport("advapi32", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CreateProcessAsUserW(
    IntPtr token, string program, string commandLine, IntPtr processAttributes, IntPtr threadAttributes,
    bool inheritHandles, uint flags, IntPtr environment, string directory,
    ref STARTUPINFO startup, out PROCESS_INFORMATION started);

  [DllImport("kernel32", SetLastError = true)]
  static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

  [DllImport("kernel32", SetLastError = true)]
  static extern bool GetExitCodeProcess(IntPtr process, out int code);

  static int Main() {
    IntPtr own, token;
    uint access = TOKEN_ASSIGN_PRIMARY | TOKEN_DUPLICATE | TOKEN_QUERY | TOKEN_ADJUST_DEFAULT;
    Must(OpenProcessToken(GetCurrentProcess(), access, out own));
    Must(CreateRestrictedToken(own, LUA_TOKEN, 0, IntPtr.Zero, 0, IntPtr.Zero, 0, IntPtr.Zero, out token));

    // What it creates belongs to this person, not to the administrators.
    SecurityIdentifier me = WindowsIdentity.GetCurrent().User;
    Set(token, TokenOwner, Bytes(me), 0);
    Set(token, TokenDefaultDacl, FullAccess(me, new SecurityIdentifier(LocalSystem)), 0);
    Set(token, TokenIntegrityLevel, Bytes(new SecurityIdentifier(MediumIntegrity)), SE_GROUP_INTEGRITY);

    var startup = new STARTUPINFO();
    startup.cb = Marshal.SizeOf(startup);
    PROCESS_INFORMATION started;
    string command = "\"" + Environment.SystemDirectory + "\\cmd.exe\"" + Arguments();
    Must(CreateProcessAsUserW(
      token, null, command, IntPtr.Zero, IntPtr.Zero, false, CREATE_NO_WINDOW, IntPtr.Zero, null,
      ref startup, out started));
    WaitForSingleObject(started.hProcess, INFINITE);
    int code;
    Must(GetExitCodeProcess(started.hProcess, out code));
    return code;
  }

  // Everything after the name of this program, exactly as it was given: cmd.exe has its own rules for quotation marks.
  static string Arguments() {
    string line = Environment.CommandLine;
    int end = line[0] == '"' ? line.IndexOf('"', 1) + 1 : (line + " ").IndexOf(' ');
    return line.Substring(end);
  }

  // TOKEN_OWNER, TOKEN_DEFAULT_DACL and TOKEN_MANDATORY_LABEL all start with a pointer to the data, which follows here;
  // the last one has a number after the pointer.
  static void Set(IntPtr token, int what, byte[] data, int attributes) {
    int head = IntPtr.Size * 2;
    IntPtr value = Marshal.AllocHGlobal(head + data.Length);
    try {
      Marshal.WriteIntPtr(value, value + head);
      Marshal.WriteIntPtr(value, IntPtr.Size, (IntPtr)attributes);
      Marshal.Copy(data, 0, value + head, data.Length);
      Must(SetTokenInformation(token, what, value, head + data.Length));
    } finally {
      Marshal.FreeHGlobal(value);
    }
  }

  static byte[] Bytes(SecurityIdentifier id) {
    var bytes = new byte[id.BinaryLength];
    id.GetBinaryForm(bytes, 0);
    return bytes;
  }

  static byte[] FullAccess(params SecurityIdentifier[] ids) {
    var list = new RawAcl(GenericAcl.AclRevision, ids.Length);
    foreach (SecurityIdentifier id in ids)
      list.InsertAce(list.Count, new CommonAce(AceFlags.None, AceQualifier.AccessAllowed, GENERIC_ALL, id, false, null));
    var bytes = new byte[list.BinaryLength];
    list.GetBinaryForm(bytes, 0);
    return bytes;
  }

  static void Must(bool ok) {
    if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error());
  }
}
