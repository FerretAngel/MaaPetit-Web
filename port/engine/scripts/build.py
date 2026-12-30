"""Build genuine C++ MaaFramework engine with project-local Emscripten/OpenCV/Boost.
Paths are passed through environment to permit CI and deterministic local reuse.
"""
import os, pathlib, subprocess, shlex, shutil
P=pathlib.Path
base=P(__file__).resolve().parents[1]
M=base/"vendor/maa-framework"
U=M/"source/MaaUtils"
lab=P(os.environ.get("MAA_BUILD_DEPS",str(base.parents[1]/".local/native")))
sdk=P(os.environ.get("EMSDK_ROOT",str(lab/"toolchain/emsdk")))
installed=P(os.environ.get("OPENCV_INSTALL",str(lab/"stage2-framework-engine/deps/opencv-install")))
H=P(os.environ.get("BOOST_INCLUDE",str(lab/"framework-wasm/headers/vcpkg/installed/maa-arm64-osx/include")))
em=sdk/"upstream/emscripten/em++"
ninja=P(os.environ.get("NINJA",str(lab/"toolchain/utilenv/bin/ninja")))
FD=base/"vendor/fastdeploy"
includes=[base/"src/platform/include",FD,H/"eigen3",M/"include",M/"source/include",M/"source/MaaFramework",M/"source/MaaCustomControlUnit",U/"include",M/"3rdparty/include",installed/"include/opencv4",H]
flags=['-std=c++20',f'-ffile-prefix-map={base.parents[1]}=.','-O1','-fexceptions','-pthread','-msimd128','-DMAA_BROWSER_ENGINE=1','-DENABLE_ORT_BACKEND','-DFASTDEPLOY_LIB','-DMAA_VERSION="5.14.2"','-include','unistd.h',*[f"-I{i}" for i in includes]]
files=sorted((M/"source/MaaFramework").rglob("*.cpp"))+sorted((M/"source/Common").rglob("*.cpp"))+sorted((M/"source/MaaCustomControlUnit").rglob("*.cpp"))
skip={"ONNXResMgr.cpp"}
files=[p for p in files if p.name not in skip]+[U/"source"/p for p in ['Logger/Logger.cpp','Encoding/Encoding.cpp','Uuid/Uuid.cpp','Platform/PlatformPosix.cpp','GpuOption/GpuOption_NotImpl.cpp','Runtime/Runtime_Posix.cpp']]+[base/"src/binding.cpp"]
# Exact pinned FastDeploy original core, CPU preprocessing/postprocessing and OCR pipeline.
# Native ORT implementation is substituted by the browser header implementing the same backend interface.
fdroot=FD/"fastdeploy"
fd_files=[]
for folder in [fdroot,fdroot/"core",fdroot/"runtime",fdroot/"utils",fdroot/"function",fdroot/"vision/common",fdroot/"vision/common/processors",fdroot/"vision/utils"]:
    fd_files += sorted(p for p in folder.glob("*.cc") if "pybind" not in p.name)
ocr=fdroot/"vision/ocr/ppocr"
fd_files += [ocr/n for n in ["dbdetector.cc","det_preprocessor.cc","det_postprocessor.cc","recognizer.cc","rec_preprocessor.cc","rec_postprocessor.cc","classifier.cc","cls_preprocessor.cc","cls_postprocessor.cc","ppocr_v2.cc"]]
fd_files += sorted((ocr/"utils").glob("*.cc"))
files += fd_files
d=base/"build";d.mkdir(exist_ok=True)
os.chdir(d)
objs=[]
# Cache individual clang compilations only. Emscripten still generates flags
# and links the complete program, including changed OpenCV archives.
compile_flags = flags
if os.environ.get("MAAPETIT_CCACHE") == "1":
    if shutil.which("ccache"):
        compile_flags = ["--compiler-wrapper", "ccache", *flags]
    else:
        print("ccache unavailable; compiling directly", flush=True)
f=[f'rule cxx\n  command = {shlex.quote(str(em))} '+shlex.join(compile_flags)+' -MMD -MF $out.d -c $in -o $out\n  depfile = $out.d\n  deps = gcc\n  description = CXX $in']
for p in files:
 o=P("obj")/(str(p.relative_to(base)).replace('/','_')+'.o')
 o.parent.mkdir(exist_ok=True); objs.append(str(o))
 f.append(f'build {o}: cxx {p}')
f+=['build all: phony '+' '.join(objs),'default all']
P('compile.ninja').write_text('\n'.join(f)+'\n')
P('source-files.txt').write_text('\n'.join(str(p.relative_to(base)) for p in files)+'\n')
subprocess.run([str(ninja),'-f','compile.ninja','-j5','-k','8'],check=True)
libs=sorted(installed.rglob('*.a'))
if not libs: raise RuntimeError("Missing Emscripten OpenCV archives")
cmd=[str(em),*flags,*objs,'-Wl,--start-group',*map(str,libs),'-Wl,--end-group','--no-entry','-sPTHREAD_POOL_SIZE=8','-sMODULARIZE=1','-sEXPORT_NAME=createMaaEngine','-sALLOW_MEMORY_GROWTH=1','-sINITIAL_MEMORY=268435456','-sMAXIMUM_MEMORY=1073741824','-sASSERTIONS=1','-sEXPORTED_RUNTIME_METHODS=FS,HEAPU8,ccall,cwrap,UTF8ToString,PThread','-sEXPORTED_FUNCTIONS=_malloc,_free','-o',str(base/'wasm/engine.js')]
P('link-command.txt').write_text(shlex.join(cmd)+'\n')
subprocess.run(cmd,check=True)
