/- Protocol-owned code. This process imports only the image's pinned libraries
   or (under policy v7) an isolated dependency stage compiled without candidate source.
   Candidate exports are parsed as data; candidate compiled objects are never loaded.
   Under policy v6 (`policy_version < 7`), behavior is 100% identical to commit 5318706. -/
import Lean
import LeanExport.Basic
import LeanExport.Parse

open Lean LeanExport

def inBundlePrefix (n : Name) (pfx : String) : Bool :=
  let p := Name.mkSimple pfx
  match n.components with
  | c :: _ :: _ =>
    if c == p then true
    else match n.components with
      | `_private :: `Candidate :: (.num .anonymous 0) :: c2 :: _ :: _ => c2 == p
      | _ => false
  | _ => false

def optStrArray (config : Json) (field : String) : IO (Array String) := do
  match config.getObjVal? field with
  | .error _ => pure #[]
  | .ok .null => pure #[]
  | .ok v => IO.ofExcept <| fromJson? v

def optString (config : Json) (field : String) : IO (Option String) := do
  match config.getObjVal? field with
  | .error _ => pure none
  | .ok .null => pure none
  | .ok v => some <$> (IO.ofExcept <| fromJson? v)

def optNat (config : Json) (field : String) (defaultVal : Nat) : IO Nat := do
  match config.getObjVal? field with
  | .error _ => pure defaultVal
  | .ok .null => pure defaultVal
  | .ok v => IO.ofExcept <| fromJson? v

unsafe def main (args : List String) : IO Unit := do
  let [configPath] := args | throw <| IO.userError "one baseline plan required"
  let config ← IO.ofExcept <| Json.parse (← IO.FS.readFile configPath)
  let modules ← IO.ofExcept <| config.getObjValAs? (Array String) "imports"
  let files ← IO.ofExcept <| config.getObjValAs? (Array String) "exports"
  let policyVersion ← optNat config "policy_version" 6
  if policyVersion < 7 then
    initSearchPath (← findSysroot)
    let imports := modules.map fun text => { module := text.toName : Import }
    let env ← importModules imports {}
    let mut names : Array Name := #[]
    for path in files do
      let exported ← parseStream <| .ofHandle (← IO.FS.Handle.mk path .read)
      for name in exported.constOrder do
        if (env.find? name).isSome then
          names := names.push name
    dumpEnv env (some names.toList) []
  else
    let extraPaths ← optStrArray config "search_paths"
    let seeds ← optStrArray config "seeds"
    let prefixFilter ← optString config "prefix"
    initSearchPath (← findSysroot) (extraPaths.toList.map System.FilePath.mk)
    enableInitializersExecution
    let imports := modules.map fun text => { module := text.toName : Import }
    let baseEnv ← importModules (loadExts := true) imports {}
    let mut env := baseEnv.setMainModule `Candidate
    let mut seen : NameSet := {}
    let mut exportedNames : Array Name := #[]
    for s in seeds do
      let n := s.toName
      if !seen.contains n then
        seen := seen.insert n
        exportedNames := exportedNames.push n
    for path in files do
      let exported ← parseStream <| .ofHandle (← IO.FS.Handle.mk path .read)
      for name in exported.constOrder do
        if seen.contains name then
          continue
        if let some pfx := prefixFilter then
          if !inBundlePrefix name pfx then
            continue
        seen := seen.insert name
        exportedNames := exportedNames.push name
        if (env.find? name).isNone && isReservedName env name then
          let mut pfx := name.getPrefix
          let mut hasTrustedPrefix := false
          while !pfx.isAnonymous do
            if (baseEnv.find? pfx).isSome then
              hasTrustedPrefix := true
              env ← env.enableRealizationsForConst {} pfx
            pfx := pfx.getPrefix
          if hasTrustedPrefix then
            try
              let (_, s) ← (executeReservedNameAction name).run
                { fileName := "<baseline>", fileMap := default, maxHeartbeats := 20000000 }
                { env } |>.toIO fun _ => IO.userError "reserved action failed"
              env := s.env
            catch _ =>
              pure ()
    let mut names : Array Name := #[]
    for name in exportedNames do
      if (env.find? name).isSome then
        names := names.push name
    dumpEnv env (some names.toList) []
