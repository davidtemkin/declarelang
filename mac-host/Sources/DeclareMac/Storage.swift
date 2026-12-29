// Storage — what a program's LocalStorage keeps (runtime device-store.ts): names and texts, in one
// SQLite file with the app's own data, ~/Library/Application Support/<bundle id>/Storage.sqlite. The
// runtime asks from a program's thread and has its answer at once, as a browser's localStorage gives
// it, so that a dataset has its data in the first frame. Each write is on disk when it returns.
// Every window of the app shares the file; the names carry each program's address, so programs from
// different places don't meet.

import Foundation
import SQLite3

final class Storage {
    static let shared = Storage()

    private let lock = NSLock()
    private var db: OpaquePointer?
    /// Why the file could not be opened: said at each request.
    private var trouble: String?
    /// SQLite keeps its own copy of what it is given (SQLITE_TRANSIENT, which Swift can't import).
    private static let copied = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

    private init() {
        let folder: URL
        // (a test's own place, where this app reads the environment at all: Packaged.swift)
        if let at = Env.vars["DECLARE_STORAGE"] { folder = URL(fileURLWithPath: at) }
        else {
            let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            folder = support.appendingPathComponent(Bundle.main.bundleIdentifier ?? "com.declarelang.mac")
        }
        do { try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true) }
        catch { trouble = error.localizedDescription; return }
        let file = folder.appendingPathComponent("Storage.sqlite").path
        guard sqlite3_open_v2(file, &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX, nil) == SQLITE_OK else { trouble = said(); return }
        sqlite3_busy_timeout(db, 2000)
        for sql in ["PRAGMA journal_mode = WAL", "PRAGMA synchronous = NORMAL",
                    "CREATE TABLE IF NOT EXISTS items (name TEXT PRIMARY KEY, text TEXT NOT NULL) WITHOUT ROWID"] {
            if sqlite3_exec(db, sql, nil, nil, nil) != SQLITE_OK { trouble = said(); return }
        }
    }

    private func said() -> String { db.map { String(cString: sqlite3_errmsg($0)) } ?? "the storage file could not be opened" }

    /// Run `sql` with `values`: its first column's text, if it answers a row, and what went wrong.
    private func run(_ sql: String, _ values: [String]) -> (text: String?, error: String?) {
        lock.lock(); defer { lock.unlock() }
        if let trouble { return (nil, trouble) }
        var q: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &q, nil) == SQLITE_OK else { return (nil, said()) }
        defer { sqlite3_finalize(q) }
        for (i, v) in values.enumerated() {
            // (by its length: a text may hold a zero character)
            let bytes = Array(v.utf8)
            let ok = bytes.withUnsafeBufferPointer { p in
                p.baseAddress == nil ? sqlite3_bind_text(q, Int32(i + 1), "", 0, Self.copied)
                    : p.baseAddress!.withMemoryRebound(to: CChar.self, capacity: bytes.count) { sqlite3_bind_text(q, Int32(i + 1), $0, Int32(bytes.count), Self.copied) }
            }
            guard ok == SQLITE_OK else { return (nil, said()) }
        }
        switch sqlite3_step(q) {
        case SQLITE_ROW:
            guard let p = sqlite3_column_text(q, 0) else { return ("", nil) }
            return (String(decoding: UnsafeBufferPointer(start: p, count: Int(sqlite3_column_bytes(q, 0))), as: UTF8.self), nil)
        case SQLITE_DONE: return (nil, nil)
        case SQLITE_FULL: return (nil, "full")
        default: return (nil, said())
        }
    }

    /// `op` on `name`: [text or null, what went wrong or null].
    func ask(_ op: String, _ name: String, _ text: String) -> [Any] {
        let r: (text: String?, error: String?)
        switch op {
        case "get": r = run("SELECT text FROM items WHERE name = ?", [name])
        case "set": r = run("INSERT INTO items (name, text) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET text = excluded.text", [name, text])
        default: r = run("DELETE FROM items WHERE name = ?", [name])
        }
        return [r.text ?? NSNull(), r.error ?? NSNull()]
    }
}
