#include "MaaFramework/MaaAPI.h"
#include <meojson/json.hpp>
#include <emscripten.h>
#include <opencv2/core/utility.hpp>
#include <opencv2/imgproc.hpp>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <deque>
#include <map>
#include <set>
#include <mutex>
#include <string>
#include <vector>
#include <memory>

namespace {
using J=json::value;
using Clock=std::chrono::steady_clock;
struct Command { std::string token, op, payload; std::vector<uint8_t> image; };
struct Session {
 MaaTasker* tasker=nullptr; MaaController* controller=nullptr; MaaResource* resource=nullptr;
 MaaCustomControllerCallbacks callbacks{};
 std::mutex mx; std::condition_variable cv;
 std::vector<uint8_t> capture_snapshot;
 std::map<std::string,std::vector<uint8_t>> captures;
 std::deque<J> events;
 std::map<std::string,std::deque<Command>> requests;
 uint64_t next_callback=0;
 uint64_t active_task=0;
 uint64_t connection=0, loading=0;
 bool closing=false, overflow=false, raw_frames=false;
 std::atomic_bool cancelled=false;
 std::atomic_bool online=false;
 std::string connection_id;
 uint64_t next_host=0;
 struct Reply { bool ready=false,accepted=false; std::vector<uint8_t> bytes; int width=0,height=0; };
 std::map<std::string,Reply> host_requests;
 std::string response;
};
using B=std::unique_ptr<MaaStringBuffer, decltype(&MaaStringBufferDestroy)>;
B sb(){return {MaaStringBufferCreate(),MaaStringBufferDestroy};}
std::string str(MaaStringBuffer* b){const char* p=MaaStringBufferGet(b);return p?p:"";}
J rect(const MaaRect* r){return r?J(json::array{r->x,r->y,r->width,r->height}):J(nullptr);}
// Notify on empty-to-nonempty transitions. Defer the poll until this lock is
// released, including when Emscripten already runs on the main thread.
void enqueue(Session& s,J value) {
 bool wake=s.events.empty();
 s.events.push_back(std::move(value));
 if(wake)MAIN_THREAD_ASYNC_EM_ASM({
   queueMicrotask(function(){ if(Module['maaWake'])Module['maaWake']($0); });
 }, &s);
}
void emit(Session& s,J x) {
 std::lock_guard lk(s.mx);
 if(s.events.size()>=4096){s.overflow=true;return;}
 enqueue(s,std::move(x));
}
// Thin standard CustomController: the authorized RemoteIO implementation owns
// connectivity, actual input acceptance and the single input release ledger.
MaaBool connect(void* p){return static_cast<Session*>(p)->online;}
MaaBool connected(void* p){return static_cast<Session*>(p)->online;}
MaaBool uuid(void* p,MaaStringBuffer* out){auto& s=*static_cast<Session*>(p);std::lock_guard lk(s.mx);return MaaStringBufferSet(out,s.connection_id.c_str());}
MaaControllerFeature features(void*){return MaaControllerFeature_UseMouseDownAndUpInsteadOfClick | MaaControllerFeature_UseKeyboardDownAndUpInsteadOfClick;}
// Native controller work executes on the C++ worker, while the browser main
// thread services this request. The deadline is for a broken host RPC only,
// not a per-task/scene deadline. Individual actual IO failures return false.
bool host_request(Session& s,J request,bool cleanup,Session::Reply* result=nullptr){
 std::unique_lock lk(s.mx);
 if(s.closing||s.overflow||(!cleanup&&s.cancelled)||s.events.size()>=4096)return false;
 auto id=std::to_string(++s.next_host);
 s.host_requests.emplace(id,Session::Reply{});
 request["id"]=id;request["cleanup"]=cleanup;
 enqueue(s,std::move(request));
 auto deadline=Clock::now()+std::chrono::seconds(30);
 s.cv.wait_until(lk,deadline,[&]{return s.closing||(!cleanup&&s.cancelled)||s.host_requests.at(id).ready;});
 auto reply=std::move(s.host_requests.at(id));s.host_requests.erase(id);
 bool ok=reply.ready&&reply.accepted&&!s.closing&&(cleanup||!s.cancelled);
 if(ok&&result)*result=std::move(reply);
 enqueue(s,json::object{{"kind","hostResult"},{"id",id},{"accepted",ok}});
 return ok;
}
constexpr size_t max_image_bytes=32u*1024*1024;
bool valid_frame(int width,int height,int channels,size_t length){
 return width>0 && height>0 && length<=max_image_bytes && uint64_t(width)*height*channels==length;
}
MaaBool capture(void* p,MaaImageBuffer* out){
 auto& s=*static_cast<Session*>(p);Session::Reply frame;
 if(!host_request(s,json::object{{"kind","captureRequest"}},false,&frame)||frame.bytes.empty())return false;
 if(!frame.width&&!frame.height)return MaaImageBufferSetEncoded(out,frame.bytes.data(),frame.bytes.size());
 if(!valid_frame(frame.width,frame.height,4,frame.bytes.size()))return false;
 cv::Mat rgba(frame.height,frame.width,CV_8UC4,frame.bytes.data()),bgr;
 cv::cvtColor(rgba,bgr,cv::COLOR_RGBA2BGR);
 return MaaImageBufferSetRawData(out,bgr.data,bgr.cols,bgr.rows,CV_8UC3);
}
bool action(Session& s,J e,bool cleanup=false){
 e["kind"]="actionRequest";
 return host_request(s,std::move(e),cleanup);
}
MaaBool click(int32_t x,int32_t y,void* p){return action(*static_cast<Session*>(p),json::object{{"type","Click"},{"x",x},{"y",y}});}
MaaBool swipe(int32_t x,int32_t y,int32_t x2,int32_t y2,int32_t duration,void* p){return action(*static_cast<Session*>(p),json::object{{"type","Swipe"},{"x",x},{"y",y},{"x2",x2},{"y2",y2},{"duration",duration}});}
MaaBool key(int32_t k,void* p){return action(*static_cast<Session*>(p),json::object{{"type","ClickKey"},{"key",k}});}
MaaBool down(int32_t k,void* p){return action(*static_cast<Session*>(p),json::object{{"type","KeyDown"},{"key",k}});}
MaaBool up(int32_t k,void* p){return action(*static_cast<Session*>(p),json::object{{"type","KeyUp"},{"key",k}},true);}
MaaBool move(int32_t contact,int32_t x,int32_t y,int32_t pressure,void* p){return action(*static_cast<Session*>(p),json::object{{"type","TouchMove"},{"x",x},{"y",y},{"contact",contact},{"pressure",pressure}});}
MaaBool scroll(int32_t dx,int32_t dy,void* p){return action(*static_cast<Session*>(p),json::object{{"type","Scroll"},{"dx",dx},{"dy",dy}});}
MaaBool inactive(void* p){return action(*static_cast<Session*>(p),json::object{{"type","ReleaseAll"}},true);}
MaaBool reject_app(const char*,void*){return false;}
MaaBool reject_shell(const char*,int64_t,void*,MaaStringBuffer*){return false;}
MaaBool pointer_down(int32_t contact,int32_t x,int32_t y,int32_t pressure,void* p){return action(*static_cast<Session*>(p),json::object{{"type","TouchDown"},{"contact",contact},{"x",x},{"y",y},{"pressure",pressure}});}
MaaBool pointer_up(int32_t contact,void* p){return action(*static_cast<Session*>(p),json::object{{"type","TouchUp"},{"contact",contact}},true);}
MaaBool relative_move(int32_t dx,int32_t dy,void* p){return action(*static_cast<Session*>(p),json::object{{"type","RelativeMove"},{"dx",dx},{"dy",dy}});}
MaaBool input_text(const char* value,void* p){return action(*static_cast<Session*>(p),json::object{{"type","InputText"},{"text",value?value:""}});}
void event(void*,const char* name,const char* detail,void* p){emit(*static_cast<Session*>(p),json::object{{"kind","event"},{"name",name?name:""},{"details",detail?detail:""}});}
J recognition(MaaTasker* tasker,MaaRecoId id){
 auto node=sb(),alg=sb(),detail=sb(); MaaBool hit=false; MaaRect box{};
 if(!id||!MaaTaskerGetRecognitionDetail(tasker,id,node.get(),alg.get(),&hit,&box,detail.get(),nullptr,nullptr))return json::object{{"ok",false},{"error","recognition unavailable"}};
 auto algorithm=str(alg.get());
 return json::object{{"ok",algorithm!="Unsupported"},{"id",std::to_string(id)},{"name",str(node.get())},{"algorithm",algorithm},{"hit",bool(hit)},{"box",rect(&box)},{"raw_detail",str(detail.get())}};
}
bool release_all(Session& s){return action(s,json::object{{"type","ReleaseAll"}},true);}
// Copy before releasing the SDK buffer. The JS side consumes each token once.
bool store_image(Session& s,const MaaImageBuffer* image,const std::string& token,J& metadata){
 const uint8_t* bytes=nullptr;
 size_t length=0;
 if(s.raw_frames){
   int width=MaaImageBufferWidth(image), height=MaaImageBufferHeight(image);
   if(width<=0||height<=0||MaaImageBufferChannels(image)!=3||uint64_t(width)*height*3>max_image_bytes)return false;
   bytes=static_cast<const uint8_t*>(MaaImageBufferGetRawData(image));
   length=size_t(width)*height*3;
   metadata["width"]=width;
   metadata["height"]=height;
 }else{
   bytes=MaaImageBufferGetEncoded(image);
   length=MaaImageBufferGetEncodedSize(image);
 }
 if(!bytes||!length||length>max_image_bytes)return false;
 std::lock_guard lk(s.mx);
 if(s.captures.size()>=8)return false;
 s.captures[token].assign(bytes,bytes+length);
 return true;
}
J process(Session& s,MaaContext* ctx,const Command& c){
 auto v=json::parse(c.payload);
 if(!v)return json::object{{"ok",false},{"error","invalid payload"}};
 auto entry=v->get("entry",std::string{}),override=v->get("override",std::string{"{}"});
 if(c.op=="recognition"||c.op=="recognitionDirect"){
   auto image=std::unique_ptr<MaaImageBuffer,decltype(&MaaImageBufferDestroy)>(MaaImageBufferCreate(),MaaImageBufferDestroy);
   if(!c.image.empty()){
     const int width=v->get("width",0),height=v->get("height",0);
     auto bytes=const_cast<uint8_t*>(c.image.data());
     const bool valid=width||height
         ? valid_frame(width,height,3,c.image.size())&&MaaImageBufferSetRawData(image.get(),bytes,width,height,CV_8UC3)
         : MaaImageBufferSetEncoded(image.get(),bytes,c.image.size());
     if(!valid)return json::object{{"ok",false},{"error","invalid recognition image"}};
   }else{
     const auto sid=MaaControllerPostScreencap(s.controller);
     if(MaaControllerWait(s.controller,sid)!=MaaStatus_Succeeded||!MaaControllerCachedImage(s.controller,image.get()))return json::object{{"ok",false},{"error","native capture failed"}};
   }
   auto id=c.op=="recognition"?MaaContextRunRecognition(ctx,entry.c_str(),override.c_str(),image.get()):MaaContextRunRecognitionDirect(ctx,entry.c_str(),override.c_str(),image.get());
   return recognition(s.tasker,id);
 }
 if(c.op=="capture"){
   auto image=std::unique_ptr<MaaImageBuffer,decltype(&MaaImageBufferDestroy)>(MaaImageBufferCreate(),MaaImageBufferDestroy);
   const auto sid=MaaControllerPostScreencap(s.controller);
   if(MaaControllerWait(s.controller,sid)!=MaaStatus_Succeeded||!MaaControllerCachedImage(s.controller,image.get()))return json::object{{"ok",false},{"error","native capture failed"}};
   J result=json::object{{"ok",true},{"imageToken",c.token}};
   if(!store_image(s,image.get(),c.token,result))return json::object{{"ok",false},{"error","invalid or oversized native capture"}};
   return result;
 }
 if(c.op=="resolution"){int32_t width=0,height=0;bool ok=MaaControllerGetResolution(s.controller,&width,&height);return json::object{{"ok",ok},{"width",width},{"height",height}};}
 if(c.op=="rawSize"){bool raw=v->get("enabled",false);return json::object{{"ok",bool(MaaControllerSetOption(s.controller,MaaCtrlOption_ScreenshotUseRawSize,&raw,sizeof raw))}};}
 if(c.op=="connected")return json::object{{"ok",true},{"connected",bool(MaaControllerConnected(s.controller))}};
 if(c.op=="runTask"){auto id=MaaContextRunTask(ctx,entry.c_str(),override.c_str());return json::object{{"ok",id!=0},{"id",std::to_string(id)}};}
 if(c.op=="overridePipeline"){return json::object{{"ok",true},{"applied",bool(MaaContextOverridePipeline(ctx,override.c_str()))}};}
 if(c.op=="nodeData"){auto b=sb();bool ok=MaaContextGetNodeData(ctx,entry.c_str(),b.get());return json::object{{"ok",ok},{"data",str(b.get())}};}
 if(c.op=="runAction"||c.op=="actionDirect"){
   auto box=v->get("box",std::vector<int>{0,0,0,0});
   if(box.size()!=4)return json::object{{"ok",false},{"error","invalid box"}};
   MaaRect r{box[0],box[1],box[2],box[3]};
   auto id=c.op=="runAction"?MaaContextRunAction(ctx,entry.c_str(),override.c_str(),&r,"{}"):MaaContextRunActionDirect(ctx,entry.c_str(),override.c_str(),&r,"{}");
   auto n=sb(),a=sb(),d=sb();MaaRect out{}; MaaBool success=false;
   bool ok=id&&MaaTaskerGetActionDetail(s.tasker,id,n.get(),a.get(),&out,&success,d.get());
   return json::object{{"ok",ok},{"id",std::to_string(id)},{"success",bool(success)},{"action",str(a.get())},{"box",rect(&out)},{"raw_detail",str(d.get())}};
 }
 if(c.op=="releaseAll")return json::object{{"ok",true},{"released",release_all(s)}};
 if(c.op=="input"){
   auto kind=v->get("kind",std::string{});int key=v->get("key",0);MaaCtrlId id=0;
   if(MaaTaskerStopping(s.tasker)&&kind!="KeyUp"&&kind!="TouchUp")return json::object{{"ok",false},{"error","Task stopping"}};
   if(kind=="KeyDown")id=MaaControllerPostKeyDown(s.controller,key);
   else if(kind=="KeyUp")id=MaaControllerPostKeyUp(s.controller,key);
   else if(kind=="ClickKey")id=MaaControllerPostClickKey(s.controller,key);
   else if(kind=="Click")id=MaaControllerPostClick(s.controller,v->get("x",0),v->get("y",0));
   else if(kind=="TouchDown")id=MaaControllerPostTouchDown(s.controller,v->get("contact",-1),v->get("x",-1),v->get("y",-1),v->get("pressure",1));
   else if(kind=="TouchUp")id=MaaControllerPostTouchUp(s.controller,v->get("contact",-1));
   else if(kind=="TouchMove")id=MaaControllerPostTouchMove(s.controller,v->get("contact",0),v->get("x",-1),v->get("y",-1),v->get("pressure",1));
   else if(kind=="Swipe")id=MaaControllerPostSwipeV2(s.controller,v->get("x",0),v->get("y",0),v->get("x2",0),v->get("y2",0),v->get("duration",0),v->get("contact",0),v->get("pressure",1));
   else if(kind=="InputText")id=MaaControllerPostInputText(s.controller,v->get("text",std::string{}).c_str());
   else if(kind=="RelativeMove")id=MaaControllerPostRelativeMove(s.controller,v->get("dx",0),v->get("dy",0));
   else if(kind=="Scroll")id=MaaControllerPostScroll(s.controller,v->get("dx",0),v->get("dy",0));
   else return json::object{{"ok",false},{"error","Unsupported input"}};
   return json::object{{"ok",id&&MaaControllerWait(s.controller,id)==MaaStatus_Succeeded}};
 }
 if(c.op=="stopping")return json::object{{"ok",true},{"stopping",bool(MaaTaskerStopping(s.tasker))}};
 return json::object{{"ok",false},{"error","unsupported context operation"}};
}
J callback_loop(Session& s,MaaContext* ctx,const std::string& id){
 J result=json::object{{"success",false}};
 for(;;){
  Command c;
  {
   std::unique_lock lk(s.mx);
   s.cv.wait_for(lk,std::chrono::milliseconds(100),[&]{return s.closing||!s.requests.at(id).empty();});
   if(s.closing||s.cancelled||s.overflow||MaaTaskerStopping(s.tasker))break;
   auto& q=s.requests.at(id);if(q.empty())continue;c=std::move(q.front());q.pop_front();
  }
  if(c.op=="finish"){auto v=json::parse(c.payload);if(v)result=std::move(*v);break;}
  J response;
  try{response=process(s,ctx,c);}catch(const std::exception& e){response=json::object{{"ok",false},{"error",e.what()}};}
  emit(s,json::object{{"kind","callbackResult"},{"id",id},{"token",c.token},{"response",std::move(response)}});
 }
 {std::lock_guard lk(s.mx);s.requests.erase(id);s.captures.erase(id);}
 emit(s,json::object{{"kind","callbackEnd"},{"id",id},{"success",result.get("success",false)}});
 return result;
}
std::string open_callback(Session& s){std::lock_guard lk(s.mx);auto id=std::to_string(++s.next_callback);s.requests.emplace(id,std::deque<Command>{});return id;}
MaaBool callback(MaaContext* ctx,MaaTaskId task,const char* node,const char* action,const char* param,MaaRecoId reco,const MaaRect* box,void* p){
 auto& s=*static_cast<Session*>(p);auto id=open_callback(s);
 emit(s,json::object{{"kind","callback"},{"id",id},{"taskId",std::to_string(task)},{"nodeName",node?node:""},{"customActionName",action?action:""},{"customActionParam",param?param:"{}"},{"recognitionId",std::to_string(reco)},{"box",rect(box)}});
 return callback_loop(s,ctx,id).get("success",false);
}
MaaBool recognition_callback(MaaContext* ctx,MaaTaskId task,const char* node,const char* name,const char* param,const MaaImageBuffer* image,const MaaRect* roi,void* p,MaaRect* out_box,MaaStringBuffer* out_detail){
 auto& s=*static_cast<Session*>(p);auto id=open_callback(s);
 J message=json::object{{"kind","recognitionCallback"},{"id",id},{"taskId",std::to_string(task)},{"nodeName",node?node:""},{"customRecognitionName",name?name:""},{"customRecognitionParam",param?param:"{}"},{"imageToken",id},{"roi",rect(roi)}};
 if(!store_image(s,image,id,message)){std::lock_guard lk(s.mx);s.requests.erase(id);return false;}
 emit(s,std::move(message));
 auto result=callback_loop(s,ctx,id);
 if(!result.get("success",false))return false;
 auto box=result.get("box",std::vector<int>{});
 if(box.size()!=4)return false;
 auto detail=result.get("detail",std::string{"{}"});
 return MaaRectSet(out_box,box[0],box[1],box[2],box[3])&&MaaStringBufferSet(out_detail,detail.c_str());
}
void destroy(Session* s){
 if(!s)return; if(s->tasker)MaaTaskerDestroy(s->tasker);if(s->resource)MaaResourceDestroy(s->resource);if(s->controller)MaaControllerDestroy(s->controller);delete s;
}
}
extern "C" {
EMSCRIPTEN_KEEPALIVE Session* web_engine_create(int online,const char* connection_id,int raw_frames){
 static std::once_flag configure_cv;std::call_once(configure_cv,[]{cv::setNumThreads(4);});
 auto s=new Session;s->raw_frames=raw_frames!=0;s->online=online!=0;s->connection_id=connection_id?connection_id:"";
 auto& c=s->callbacks;c.connect=connect;c.connected=connected;c.request_uuid=uuid;c.get_features=features;c.screencap=capture;c.click=click;c.swipe=swipe;c.click_key=key;c.key_down=down;c.key_up=up;c.scroll=scroll;c.inactive=inactive;c.start_app=reject_app;c.stop_app=reject_app;c.shell=reject_shell;c.touch_down=pointer_down;c.touch_move=move;c.touch_up=pointer_up;c.relative_move=relative_move;c.input_text=input_text;
 s->controller=MaaCustomControllerCreate(&s->callbacks,s);s->resource=MaaResourceCreate();s->tasker=MaaTaskerCreate();
 if(!s->controller||!s->resource||!s->tasker){destroy(s);return nullptr;}
 MaaControllerAddSink(s->controller,event,s);MaaResourceAddSink(s->resource,event,s);MaaTaskerAddSink(s->tasker,event,s);MaaTaskerAddContextSink(s->tasker,event,s);
 int32_t short_side=720; if(!MaaControllerSetOption(s->controller,MaaCtrlOption_ScreenshotTargetShortSide,&short_side,sizeof short_side)){destroy(s);return nullptr;}
 s->connection=MaaControllerPostConnection(s->controller);
 return s;
}
EMSCRIPTEN_KEEPALIVE void web_engine_connection_state(Session* s,int online){if(s)s->online=online!=0;}
EMSCRIPTEN_KEEPALIVE int web_engine_host_reply(Session* s,const char* id,int accepted,const uint8_t* bytes,int len,int width,int height){if(!s||!id||len<0||len>32*1024*1024||(!bytes&&len))return 0;std::lock_guard lk(s->mx);auto i=s->host_requests.find(id);if(i==s->host_requests.end()||i->second.ready)return 0;i->second.ready=true;i->second.accepted=accepted;i->second.width=width;i->second.height=height;if(len)i->second.bytes.assign(bytes,bytes+len);s->cv.notify_all();return 1;}
EMSCRIPTEN_KEEPALIVE int web_engine_connection(Session* s){return s?MaaControllerStatus(s->controller,s->connection):0;}
EMSCRIPTEN_KEEPALIVE int web_engine_load(Session* s,const char* path){if(!s||!path||MaaTaskerRunning(s->tasker))return 0;s->loading=MaaResourcePostBundle(s->resource,path);return s->loading!=0;}
EMSCRIPTEN_KEEPALIVE int web_engine_load_status(Session* s){return s?MaaResourceStatus(s->resource,s->loading):0;}
EMSCRIPTEN_KEEPALIVE int web_engine_bind(Session* s){return s&&MaaResourceLoaded(s->resource)&&MaaTaskerBindResource(s->tasker,s->resource)&&MaaTaskerBindController(s->tasker,s->controller)&&MaaTaskerInited(s->tasker);}
EMSCRIPTEN_KEEPALIVE int web_engine_register(Session* s,const char* name){return s&&name&&*name&&!MaaTaskerRunning(s->tasker)&&MaaResourceRegisterCustomAction(s->resource,name,callback,s);}
EMSCRIPTEN_KEEPALIVE int web_engine_register_recognition(Session* s,const char* name){return s&&name&&*name&&!MaaTaskerRunning(s->tasker)&&MaaResourceRegisterCustomRecognition(s->resource,name,recognition_callback,s);}
EMSCRIPTEN_KEEPALIVE const char* web_engine_post(Session* s,const char* entry,const char* overrides){if(!s||!entry||!MaaTaskerInited(s->tasker)||MaaTaskerRunning(s->tasker))return "0";s->cancelled=false;s->active_task=MaaTaskerPostTask(s->tasker,entry,overrides?overrides:"{}");s->response=std::to_string(s->active_task);return s->response.c_str();}
EMSCRIPTEN_KEEPALIVE int web_engine_running(Session* s){return s&&MaaTaskerRunning(s->tasker);}
EMSCRIPTEN_KEEPALIVE int web_engine_status(Session* s){return s?MaaTaskerStatus(s->tasker,s->active_task):0;}
EMSCRIPTEN_KEEPALIVE int web_engine_stop(Session* s){if(!s)return 0;s->cancelled=true; auto id=MaaTaskerPostStop(s->tasker);s->cv.notify_all();return id!=0;}
EMSCRIPTEN_KEEPALIVE const char* web_engine_poll(Session* s){if(!s)return "[]";json::array array;{std::lock_guard lk(s->mx);while(!s->events.empty()){array.emplace_back(std::move(s->events.front()));s->events.pop_front();}if(s->overflow){array.emplace_back(json::object{{"kind","error"},{"error","event capacity exceeded"}});}}s->response=J(array).to_string();return s->response.c_str();}
EMSCRIPTEN_KEEPALIVE int web_engine_command(Session* s,const char* id,const char* token,const char* op,const char* payload){if(!s||!id||!token||!op||!payload)return 0;std::lock_guard lk(s->mx);auto i=s->requests.find(id);if(i==s->requests.end()||i->second.size()>=64)return 0;i->second.push_back({token,op,payload});s->cv.notify_all();return 1;}
EMSCRIPTEN_KEEPALIVE int web_engine_command_image(Session* s,const char* id,const char* token,const char* op,const char* payload,const uint8_t* bytes,int len){if(!s||!id||!token||!op||!payload||!bytes||len<=0||len>32*1024*1024)return 0;std::lock_guard lk(s->mx);auto i=s->requests.find(id);if(i==s->requests.end()||i->second.size()>=8)return 0;i->second.push_back({token,op,payload,std::vector<uint8_t>(bytes,bytes+len)});s->cv.notify_all();return 1;}
EMSCRIPTEN_KEEPALIVE int web_engine_capture_size(Session* s,const char* token){if(!s||!token)return 0;std::lock_guard lk(s->mx);auto i=s->captures.find(token);if(i==s->captures.end())return 0;s->capture_snapshot=std::move(i->second);s->captures.erase(i);return s->capture_snapshot.size();}
EMSCRIPTEN_KEEPALIVE uintptr_t web_engine_capture_ptr(Session* s){return s?reinterpret_cast<uintptr_t>(s->capture_snapshot.data()):0;}
EMSCRIPTEN_KEEPALIVE int web_engine_dispose(Session* s){if(!s||MaaTaskerRunning(s->tasker))return 0;{std::lock_guard lk(s->mx);if(!s->requests.empty())return 0;s->closing=true;}destroy(s);return 1;}
}
