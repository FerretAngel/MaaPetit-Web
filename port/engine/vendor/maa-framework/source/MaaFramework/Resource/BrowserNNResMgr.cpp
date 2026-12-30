#include "BrowserNNResMgr.h"
#include "MaaUtils/File.hpp"
#include "MaaUtils/Logger.h"
#include "MaaUtils/Platform.h"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstring>
#include <limits>
#include <fstream>
#include <ranges>
#include <emscripten.h>
#include <emscripten/threading.h>

namespace
{
// Int32 offsets agreed with browser bridge. Shared Wasm memory is owned by engine.
// Main/JS claims request using Atomics, writes actual raw ORT output and notifies.
// The session keeps its model immutable and alive for each synchronous request.
// Metadata binds its address to a worker model. No native pointer leaves the bridge.
enum { State, Serial, Op, ModelPtr, ModelLen, InputPtr, InputCount, InputRank,
       InputD0, InputD1, InputD2, InputD3, OutputPtr, OutputCap, OutputCount,
       OutputRank, OutputD0, OutputD1, OutputD2, OutputD3, ErrorPtr, ErrorCap, ErrorLen, Size };
alignas(64) int32_t mailbox[Size]{};
constexpr size_t kMaxModelBytes = 32 * 1024 * 1024;
std::array<float,3*1280*1280> input_storage;
std::array<float,24*1024*1024> output_storage; // Capacity for one wide OCR sample; batch scheduling is independent.
std::array<char,512> error_storage;
std::mutex mailbox_mutex;
uint32_t request_serial = 0;
constexpr double kTimeoutMs = 45000;

template<class T> int32_t ptr(T* pointer)
{
    return static_cast<int32_t>(reinterpret_cast<uintptr_t>(pointer));
}
struct Reply
{
    std::array<int64_t,4> shape{};
    std::vector<float> data;
    std::vector<int64_t> output_shape;
};
std::optional<Reply> request(int opcode, const std::vector<uint8_t>& model, const std::vector<float>& input,
                             const std::array<int64_t,4>& shape)
{
    if (emscripten_is_main_browser_thread()) {
        LogError << "Browser inference must run on a MaaFramework pthread, not UI main";
        return std::nullopt;
    }
    if (model.empty() || model.size() > kMaxModelBytes || input.size() > input_storage.size()) {
        LogError << "Browser inference buffer capacity exceeded";
        return std::nullopt;
    }
    std::lock_guard lock(mailbox_mutex);
    std::atomic_ref<int32_t> state(mailbox[State]);
    if (state.load()!=0) {
        LogError << "Browser inference mailbox not idle";
        return std::nullopt;
    }
    std::copy(input.begin(),input.end(),input_storage.begin());
    mailbox[Serial]=static_cast<int32_t>(++request_serial);
    mailbox[Op]=opcode;
    mailbox[ModelPtr]=ptr(model.data());
    mailbox[ModelLen]=static_cast<int32_t>(model.size());
    mailbox[InputPtr]=ptr(input_storage.data());
    mailbox[InputCount]=static_cast<int32_t>(input.size());
    mailbox[InputRank]=opcode==2?4:0;
    for (size_t i=0;i<shape.size();++i) mailbox[InputD0+i]=static_cast<int32_t>(shape[i]);
    mailbox[OutputPtr]=ptr(output_storage.data());
    mailbox[OutputCap]=static_cast<int32_t>(output_storage.size());
    mailbox[OutputCount]=0; mailbox[OutputRank]=0;
    std::fill(mailbox+OutputD0,mailbox+OutputD3+1,0);
    mailbox[ErrorPtr]=ptr(error_storage.data());
    mailbox[ErrorCap]=static_cast<int32_t>(error_storage.size());
    mailbox[ErrorLen]=0;
    state.store(1,std::memory_order_release);
    emscripten_futex_wake(mailbox,INT32_MAX);
    const double deadline=emscripten_get_now()+kTimeoutMs;
    for (;;) {
        int32_t current=state.load(std::memory_order_acquire);
        if (current==3 || current==4) break;
        double remaining=deadline-emscripten_get_now();
        if (remaining<=0 && current!=5) {
            // State 5 is a short JS critical write; never recycle buffers mid-write.
            if (state.compare_exchange_strong(current,0)) {
                LogError << "Browser ONNX worker timed out";
                return std::nullopt;
            }
            continue;
        }
        emscripten_futex_wait(mailbox,current,std::max(1.0,std::min(remaining,250.0)));
    }
    if (state.load()==4) {
        auto n=std::clamp(mailbox[ErrorLen],0,static_cast<int32_t>(error_storage.size()));
        LogError << "Browser ONNX worker failed" << std::string_view(error_storage.data(),size_t(n));
        state.store(0);
        return std::nullopt;
    }
    Reply reply;
    if (opcode==1) {
        if (mailbox[OutputRank]!=4) {
            LogError << "Browser classifier requires rank-4 input";
            state.store(0);
            return std::nullopt;
        }
        for(size_t i=0;i<4;++i) reply.shape[i]=mailbox[OutputD0+i];
    } else {
        const auto size=mailbox[OutputCount];
        const int rank=mailbox[OutputRank]; long long count=1;
        bool valid_shape=rank>=1&&rank<=4;
        if(valid_shape)for(int i=0;i<rank;++i){auto d=mailbox[OutputD0+i];if(d<=0||d>size){valid_shape=false;break;}count*=d;if(count>size){valid_shape=false;break;}reply.output_shape.push_back(d);}
        valid_shape=valid_shape&&count==size;
        if (size<=0 || size>static_cast<int32_t>(output_storage.size()) || !valid_shape) {
            LogError << "Browser inference invalid output shape";
            state.store(0);
            return std::nullopt;
        }
        reply.data.assign(output_storage.begin(),output_storage.begin()+size);
        if (!std::ranges::all_of(reply.data,[](float x){ return std::isfinite(x); })) {
            LogError << "Browser classifier output is non-finite";
            state.store(0);
            return std::nullopt;
        }
    }
    state.store(0,std::memory_order_release);
    return reply;
}
}
extern "C" EMSCRIPTEN_KEEPALIVE uintptr_t maa_browser_nn_mailbox()
{
    return reinterpret_cast<uintptr_t>(mailbox);
}

MAA_RES_NS_BEGIN
std::shared_ptr<BrowserClassifierSession> BrowserClassifierSession::create(const std::filesystem::path& file)
{
    auto result=std::make_shared<BrowserClassifierSession>();
    // Real bundled weight bytes, not a model-name-only dispatcher.
    result->model_=read_file<std::vector<uint8_t>>(file);
    auto meta=request(1,result->model_,{},{});
    if (!meta) return nullptr;
    const auto& dims=meta->shape;
    if((dims[0]!=1&&dims[0]!=-1)||dims[1]!=3||dims[2]==0||dims[3]==0) {
        LogError << "Unsupported browser classifier input shape" << VAR(dims);
        return nullptr;
    }
    result->shape_=dims;
    return result;
}
std::optional<std::vector<float>> BrowserClassifierSession::run(const std::vector<float>& input) const
{
    if (input.size()!=size_t(shape_[0]*shape_[1]*shape_[2]*shape_[3])) {
        LogError << "Input shape and tensor length disagree";
        return std::nullopt;
    }
    auto result=request(2,model_,input,shape_);
    if (!result||result->output_shape.size()!=2||result->output_shape[0]!=1) return std::nullopt;
    return std::move(result->data);
}
std::optional<BrowserTensor> BrowserClassifierSession::infer(const std::vector<float>& input,const std::array<int64_t,4>& dims) const
{
 if(dims[0]!=1||dims[1]!=3||dims[2]<=0||dims[3]<=0||input.size()>input_storage.size()||input.size()!=size_t(dims[0]*dims[1]*dims[2]*dims[3])) return std::nullopt;
 for(size_t i=0;i<4;i++)if(shape_[i]>0&&dims[i]!=shape_[i])return std::nullopt;
 auto r=request(2,model_,input,dims);
 if(!r)return std::nullopt;
 return BrowserTensor{std::move(r->output_shape),std::move(r->data)};
}
bool BrowserNNResMgr::lazy_load_classifier(const std::filesystem::path& path)
{
    std::lock_guard lock(mutex_);
    if (!std::filesystem::is_directory(path)) return false;
    classifier_roots_.push_back(path);
    return true;
}
std::shared_ptr<BrowserClassifierSession> BrowserNNResMgr::classifier(const std::string& name)
{
    std::lock_guard lock(mutex_);
    if (auto i=classifiers_.find(name);i!=classifiers_.end()) return i->second;
    // Same reverse-priority, exact filename resolution as native ONNXResMgr::load.
    for (const auto& root:classifier_roots_|std::views::reverse) {
        const auto file=root/MAA_NS::path(name);
        if(!std::filesystem::is_regular_file(file)) continue;
        auto session=BrowserClassifierSession::create(file);
        if(session) classifiers_.emplace(name,session);
        return session;
    }
    LogError<<"Browser classifier model not found"<<VAR(name);
    return nullptr;
}
bool BrowserNNResMgr::lazy_load_detector(const std::filesystem::path& path){std::lock_guard lock(mutex_);if(!std::filesystem::is_directory(path))return false;detector_roots_.push_back(path);return true;}
std::shared_ptr<BrowserClassifierSession> BrowserNNResMgr::detector(const std::string& name){
 std::lock_guard lock(mutex_);auto key="det:"+name;if(auto it=classifiers_.find(key);it!=classifiers_.end())return it->second;
 for(const auto& root:detector_roots_|std::views::reverse){auto p=root/MAA_NS::path(name);if(!std::filesystem::is_regular_file(p))continue;auto session=BrowserClassifierSession::create(p);if(session)classifiers_[key]=session;return session;}return nullptr;
}
bool BrowserNNResMgr::lazy_load_ocr(const std::filesystem::path& path){std::lock_guard lock(mutex_);if(!std::filesystem::is_directory(path))return false;ocr_roots_.push_back(path);return true;}
std::shared_ptr<BrowserClassifierSession> BrowserNNResMgr::ocr(const std::string& name,const std::string& file){
 std::lock_guard lock(mutex_);auto key="ocr:"+name+":"+file;if(auto it=classifiers_.find(key);it!=classifiers_.end())return it->second;
 for(const auto& root:ocr_roots_|std::views::reverse){auto p=root/MAA_NS::path(name)/file;if(!std::filesystem::is_regular_file(p))continue;auto session=BrowserClassifierSession::create(p);if(session)classifiers_[key]=session;return session;}return nullptr;
}
std::vector<std::string> BrowserNNResMgr::ocr_keys(const std::string& name){
 std::lock_guard lock(mutex_);
 for(const auto& root:ocr_roots_|std::views::reverse){auto p=root/MAA_NS::path(name)/"keys.txt";std::ifstream f(p);if(!f)continue;std::string line;std::vector<std::string> keys{""};while(std::getline(f,line)){if(!line.empty()&&line.back()=='\r')line.pop_back();keys.push_back(line);}keys.push_back(" ");return keys;}return {};
}
void BrowserNNResMgr::clear()
{
    std::lock_guard lock(mutex_);
    classifier_roots_.clear(); detector_roots_.clear(); ocr_roots_.clear(); classifiers_.clear();
}
MAA_RES_NS_END
