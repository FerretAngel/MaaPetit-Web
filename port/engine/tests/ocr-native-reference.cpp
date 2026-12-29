// Offline original MaaFramework wheel reference. No real controller, keys or mouse.
#include <MaaFramework/MaaAPI.h>
#include <MaaFramework/Instance/MaaCustomController.h>
#include <fstream>
#include <iostream>
#include <iterator>
#include <vector>
#include <string>
std::vector<uint8_t> frame;
MaaBool connected(void*){return true;}
MaaBool uuid(void*,MaaStringBuffer* out){return MaaStringBufferSet(out,"offline-reference");}
MaaControllerFeature features(void*){return MaaControllerFeature_None;}
MaaBool capture(void*,MaaImageBuffer* out){return MaaImageBufferSetEncoded(out,frame.data(),frame.size());}
MaaBool denyApp(const char*,void*){return false;}
MaaBool denyKey(int32_t,void*){return false;}
MaaBool denyClick(int32_t,int32_t,void*){return false;}
MaaBool denySwipe(int32_t,int32_t,int32_t,int32_t,int32_t,void*){return false;}
MaaBool denyTouch(int32_t,int32_t,int32_t,int32_t,void*){return false;}
MaaBool denyShell(const char*,int64_t,void*,MaaStringBuffer*){return false;}

std::string report(MaaContext* c,const char* param,MaaRect& box) {
 auto image=MaaImageBufferCreate();MaaImageBufferSetEncoded(image,frame.data(),frame.size());
 auto id=MaaContextRunRecognitionDirect(c,"OCR",param,image);
 auto tasker=MaaContextGetTasker(c);auto node=MaaStringBufferCreate();auto algo=MaaStringBufferCreate();auto detail=MaaStringBufferCreate();
 MaaBool hit=0;bool ok=MaaTaskerGetRecognitionDetail(tasker,id,node,algo,&hit,&box,detail,nullptr,nullptr);
 std::string result=ok&&hit?MaaStringBufferGet(detail):"";
 MaaImageBufferDestroy(image);MaaStringBufferDestroy(node);MaaStringBufferDestroy(algo);MaaStringBufferDestroy(detail);
 return result;
}
MaaBool callback(MaaContext* c,MaaTaskId,const char*,const char*,const char*,MaaRecoId,const MaaRect*,void*) {
 MaaRect box{};auto full=report(c,R"({"roi":[0,0,1280,720]})",box);
 std::cout<<"OCR_FULL "<<full<<std::endl;
 std::string param="{\"roi\":["+std::to_string(box.x)+","+std::to_string(box.y)+","+std::to_string(box.width)+","+std::to_string(box.height)+"],\"only_rec\":true}";
 auto line=report(c,param.c_str(),box);std::cout<<"OCR_LINE "<<line<<std::endl;
 return !full.empty()&&!line.empty();
}
int main(int argc,char**argv){
 if(argc!=3)return 2;
 std::ifstream f(argv[1],std::ios::binary);frame.assign(std::istreambuf_iterator<char>(f),{});
 MaaCustomControllerCallbacks callbacks{
 .connect=connected,.connected=connected,.request_uuid=uuid,.get_features=features,
 .start_app=denyApp,.stop_app=denyApp,.screencap=capture,.click=denyClick,.swipe=denySwipe,
 .touch_down=denyTouch,.touch_move=denyTouch,.touch_up=denyKey,.click_key=denyKey,.input_text=denyApp,
 .key_down=denyKey,.key_up=denyKey,.scroll=denyClick,.relative_move=denyClick,.shell=denyShell,.inactive=connected
 };
 auto r=MaaResourceCreate();auto c=MaaCustomControllerCreate(&callbacks,nullptr);auto t=MaaTaskerCreate();
 if(!r||!c||!t){std::cerr<<"initialization failed\n";return 3;}
 auto status=MaaResourceWait(r,MaaResourcePostBundle(r,argv[2]));
 if(status!=3000||MaaControllerWait(c,MaaControllerPostConnection(c))!=3000||!MaaTaskerBindResource(t,r)||!MaaTaskerBindController(t,c)||!MaaResourceRegisterCustomAction(r,"test.callback",callback,nullptr)){std::cerr<<"resource/controller failed: "<<status<<"\n";return 4;}
 auto id=MaaTaskerPostTask(t,"Start","{}");auto done=MaaTaskerWait(t,id);
 std::cout<<"NATIVE_TASK_STATUS "<<done<<std::endl;
 MaaTaskerDestroy(t);MaaControllerDestroy(c);MaaResourceDestroy(r);
 return done==3000?0:5;
}
